/**
 * ========================================
 * ENHANCED CONTENT EXTRACTOR
 * ========================================
 * Sistema avançado de extração de conteúdo com:
 * - OCR para texto em imagens (Tesseract.js)
 * - Extração completa de conteúdo dinâmico
 * - Detecção de elementos flutuantes
 * - Captura de conteúdo de iframes
 * 
 * Autor: Link Mágico V8.0
 * Data: 2025
 */

const Tesseract = require('tesseract.js');
const cheerio = require('cheerio');
const path = require('path');
const {
    validatePublicHttpUrlSyntax,
    resolveAndVerifyPublicUrl,
    safeFetchPublicUrl,
    sanitizeLogUrl
} = require('./lib/utils/ssrf-guard');

const MAX_OCR_IMAGE_BYTES = 3 * 1024 * 1024; // 3 MB por imagem para evitar OOM no processo
const MAX_OCR_IMAGE_DIMENSION = 8192;
const MAX_OCR_IMAGE_PIXELS = 25 * 1024 * 1024;
const ALLOWED_RASTER_MIME_MAP = new Map([
    ['image/png', 'png'],
    ['image/jpeg', 'jpeg'],
    ['image/jpg', 'jpeg'],
    ['image/webp', 'webp'],
    ['image/gif', 'gif'],
    ['image/bmp', 'bmp'],
    ['image/x-ms-bmp', 'bmp'],
    ['image/tiff', 'tiff']
]);

function normalizeContentType(headerVal) {
    if (!headerVal) return '';
    const raw = Array.isArray(headerVal) ? headerVal[0] : String(headerVal);
    return raw.split(';')[0].trim().toLowerCase();
}

function containsEmbeddedMarkup(buf) {
    if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
    const markupRegex = /<\s*(?:svg|html|!doctype|script|iframe|object|embed|xml)\b/;
    const headLen = Math.min(buf.length, 65536);
    const headSample = buf.subarray(0, headLen)
        .toString('latin1')
        .replace(/\u0000/g, '')
        .toLowerCase();
    if (markupRegex.test(headSample)) return true;
    if (buf.length > headLen) {
        const tailStart = Math.max(headLen, buf.length - 16384);
        const tailSample = buf.subarray(tailStart)
            .toString('latin1')
            .replace(/\u0000/g, '')
            .toLowerCase();
        if (markupRegex.test(tailSample)) return true;
    }
    return false;
}

function detectRasterImageSignature(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
    if (containsEmbeddedMarkup(buf)) return null;

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4E &&
        buf[3] === 0x47 &&
        buf[4] === 0x0D &&
        buf[5] === 0x0A &&
        buf[6] === 0x1A &&
        buf[7] === 0x0A
    ) {
        return 'png';
    }

    // JPEG: FF D8 FF
    if (buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
        return 'jpeg';
    }

    // GIF: GIF87a ou GIF89a
    if (buf.length >= 6) {
        const sig6 = buf.subarray(0, 6).toString('ascii');
        if (sig6 === 'GIF87a' || sig6 === 'GIF89a') {
            return 'gif';
        }
    }

    // WEBP: RIFF....WEBP
    if (
        buf.length >= 12 &&
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
        return 'webp';
    }

    // TIFF: II*\0 ou MM\0*
    if (
        (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2A && buf[3] === 0x00) ||
        (buf[0] === 0x4D && buf[1] === 0x4D && buf[2] === 0x00 && buf[3] === 0x2A)
    ) {
        return 'tiff';
    }

    // BMP: BM (exige pelo menos 6 bytes para evitar falsos positivos triviais)
    if (buf.length >= 6 && buf[0] === 0x42 && buf[1] === 0x4D) {
        return 'bmp';
    }

    return null;
}

function areImageDimensionsWithinLimits(width, height, maxDim, maxPixels) {
    if (!Number.isInteger(width) || !Number.isInteger(height)) return false;
    if (width <= 0 || height <= 0) return false;
    if (width > maxDim || height > maxDim) return false;
    if ((width * height) > maxPixels) return false;
    return true;
}

function validateRasterImageBuffer(buf, expectedFormat = null, options = {}) {
    const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0
        ? options.maxBytes
        : MAX_OCR_IMAGE_BYTES;
    const maxDim = Number.isInteger(options.maxImageDimension) && options.maxImageDimension > 0
        ? options.maxImageDimension
        : MAX_OCR_IMAGE_DIMENSION;
    const maxPixels = Number.isInteger(options.maxImagePixels) && options.maxImagePixels > 0
        ? options.maxImagePixels
        : MAX_OCR_IMAGE_PIXELS;

    if (!Buffer.isBuffer(buf) || buf.length < 12) {
        return { valid: false, format: null, width: null, height: null, reason: 'IMAGE_EMPTY_OR_TRUNCATED' };
    }
    if (buf.length > maxBytes) {
        return { valid: false, format: null, width: null, height: null, reason: 'IMAGE_TOO_LARGE' };
    }
    if (containsEmbeddedMarkup(buf)) {
        return { valid: false, format: null, width: null, height: null, reason: 'IMAGE_EMBEDDED_MARKUP' };
    }

    const format = detectRasterImageSignature(buf);
    if (!format) {
        return { valid: false, format: null, width: null, height: null, reason: 'IMAGE_UNKNOWN_MAGIC' };
    }
    if (expectedFormat && format !== expectedFormat) {
        return { valid: false, format, width: null, height: null, reason: 'IMAGE_MIME_MISMATCH' };
    }

    if (format === 'png') {
        // Exige estrutura mínima com IHDR completo (>= 33 bytes) + chunk IEND
        if (buf.length < 33) {
            return { valid: false, format, width: null, height: null, reason: 'PNG_TRUNCATED_IHDR' };
        }
        if (buf.readUInt32BE(8) !== 13 || buf.subarray(12, 16).toString('ascii') !== 'IHDR') {
            return { valid: false, format, width: null, height: null, reason: 'PNG_INVALID_OR_TRUNCATED_IHDR' };
        }
        const width = buf.readUInt32BE(16);
        const height = buf.readUInt32BE(20);
        if (!areImageDimensionsWithinLimits(width, height, maxDim, maxPixels)) {
            return { valid: false, format, width, height, reason: 'IMAGE_DIMENSIONS_EXCEEDED' };
        }
        let offset = 8;
        let sawIend = false;
        while (offset + 12 <= buf.length) {
            const chunkLen = buf.readUInt32BE(offset);
            if (chunkLen > maxBytes || (offset + 12 + chunkLen) > buf.length) {
                return { valid: false, format, width, height, reason: 'PNG_TRUNCATED_CHUNK' };
            }
            const chunkType = buf.subarray(offset + 4, offset + 8).toString('ascii');
            if (!/^[A-Za-z]{4}$/.test(chunkType)) {
                return { valid: false, format, width, height, reason: 'PNG_INVALID_CHUNK_TYPE' };
            }
            offset += 12 + chunkLen;
            if (chunkType === 'IEND') {
                if (chunkLen !== 0) {
                    return { valid: false, format, width, height, reason: 'PNG_INVALID_IEND' };
                }
                sawIend = true;
                break;
            }
        }
        if (!sawIend) {
            return { valid: false, format, width, height, reason: 'PNG_MISSING_IEND' };
        }
        return { valid: true, format, width, height, reason: null };
    }

    if (format === 'jpeg') {
        if (buf.length < 15) {
            return { valid: false, format, width: null, height: null, reason: 'JPEG_TRUNCATED' };
        }
        const hasEoi = buf[buf.length - 2] === 0xFF && buf[buf.length - 1] === 0xD9;
        if (!hasEoi) {
            return { valid: false, format, width: null, height: null, reason: 'JPEG_TRUNCATED_NO_EOI' };
        }
        let pos = 2;
        let width = null;
        let height = null;
        let sawSof = false;
        while (pos < buf.length) {
            if (buf[pos] !== 0xFF) {
                return { valid: false, format, width, height, reason: 'JPEG_INVALID_MARKER_SYNC' };
            }
            while (pos < buf.length && buf[pos] === 0xFF) pos++;
            if (pos >= buf.length) {
                return { valid: false, format, width, height, reason: 'JPEG_TRUNCATED_SEGMENT' };
            }
            const marker = buf[pos];
            pos++;
            if (marker === 0xD9) {
                break;
            }
            if (marker === 0x00 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {
                continue;
            }
            if (marker === 0xDA) {
                // Start of Scan: dimensões SOF devem ter sido lidas antes dos dados comprimidos
                break;
            }
            if (pos + 2 > buf.length) {
                return { valid: false, format, width, height, reason: 'JPEG_TRUNCATED_SEGMENT' };
            }
            const segLen = buf.readUInt16BE(pos);
            if (segLen < 2 || (pos + segLen) > buf.length) {
                return { valid: false, format, width, height, reason: 'JPEG_TRUNCATED_OR_INVALID_SEGMENT' };
            }
            const isSof = (marker >= 0xC0 && marker <= 0xC3) || (marker >= 0xC5 && marker <= 0xC7) ||
                (marker >= 0xC9 && marker <= 0xCB) || (marker >= 0xCD && marker <= 0xCF);
            if (isSof) {
                if (segLen < 8) {
                    return { valid: false, format, width, height, reason: 'JPEG_TRUNCATED_SOF' };
                }
                height = buf.readUInt16BE(pos + 3);
                width = buf.readUInt16BE(pos + 5);
                if (!areImageDimensionsWithinLimits(width, height, maxDim, maxPixels)) {
                    return { valid: false, format, width, height, reason: 'IMAGE_DIMENSIONS_EXCEEDED' };
                }
                sawSof = true;
            }
            pos += segLen;
        }
        if (!sawSof || width === null || height === null) {
            return { valid: false, format, width, height, reason: 'JPEG_MISSING_SOF' };
        }
        return { valid: true, format, width, height, reason: null };
    }

    if (format === 'gif') {
        if (buf.length < 14 || buf[buf.length - 1] !== 0x3B) {
            return { valid: false, format, width: null, height: null, reason: 'GIF_TRUNCATED_OR_INVALID' };
        }
        const width = buf.readUInt16LE(6);
        const height = buf.readUInt16LE(8);
        if (!areImageDimensionsWithinLimits(width, height, maxDim, maxPixels)) {
            return { valid: false, format, width, height, reason: 'IMAGE_DIMENSIONS_EXCEEDED' };
        }
        return { valid: true, format, width, height, reason: null };
    }

    if (format === 'webp') {
        if (buf.length < 20) {
            return { valid: false, format, width: null, height: null, reason: 'WEBP_TRUNCATED' };
        }
        const riffSize = buf.readUInt32LE(4);
        if (riffSize < 12 || (riffSize + 8) > buf.length) {
            return { valid: false, format, width: null, height: null, reason: 'WEBP_TRUNCATED_RIFF' };
        }
        const fourCC = buf.subarray(12, 16).toString('ascii');
        let width = null;
        let height = null;
        if (fourCC === 'VP8X') {
            if (buf.length < 30) return { valid: false, format, width: null, height: null, reason: 'WEBP_TRUNCATED_VP8X' };
            width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
            height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        } else if (fourCC === 'VP8L') {
            if (buf.length < 25 || buf[20] !== 0x2F) return { valid: false, format, width: null, height: null, reason: 'WEBP_INVALID_VP8L' };
            const bits = buf.readUInt32LE(21);
            width = (bits & 0x3FFF) + 1;
            height = ((bits >> 14) & 0x3FFF) + 1;
        } else if (fourCC === 'VP8 ') {
            if (buf.length < 30 || buf[23] !== 0x9D || buf[24] !== 0x01 || buf[25] !== 0x2A) {
                return { valid: false, format, width: null, height: null, reason: 'WEBP_INVALID_VP8' };
            }
            width = buf.readUInt16LE(26) & 0x3FFF;
            height = buf.readUInt16LE(28) & 0x3FFF;
        } else {
            return { valid: false, format, width: null, height: null, reason: 'WEBP_UNKNOWN_CHUNK' };
        }
        if (!areImageDimensionsWithinLimits(width, height, maxDim, maxPixels)) {
            return { valid: false, format, width, height, reason: 'IMAGE_DIMENSIONS_EXCEEDED' };
        }
        return { valid: true, format, width, height, reason: null };
    }

    if (format === 'bmp') {
        if (buf.length < 26) {
            return { valid: false, format, width: null, height: null, reason: 'BMP_TRUNCATED' };
        }
        const declaredSize = buf.readUInt32LE(2);
        const pixelOffset = buf.readUInt32LE(10);
        const dibSize = buf.readUInt32LE(14);
        if (declaredSize < 26 || declaredSize > buf.length || pixelOffset < 14 || pixelOffset >= buf.length) {
            return { valid: false, format, width: null, height: null, reason: 'BMP_INVALID_OR_TRUNCATED_HEADER' };
        }
        let width = 0;
        let height = 0;
        if (dibSize === 12 && buf.length >= 26) {
            width = buf.readUInt16LE(18);
            height = buf.readUInt16LE(20);
        } else if (dibSize >= 40 && buf.length >= 54) {
            width = buf.readInt32LE(18);
            height = Math.abs(buf.readInt32LE(22));
        } else {
            return { valid: false, format, width: null, height: null, reason: 'BMP_TRUNCATED_DIB' };
        }
        if (!areImageDimensionsWithinLimits(width, height, maxDim, maxPixels)) {
            return { valid: false, format, width, height, reason: 'IMAGE_DIMENSIONS_EXCEEDED' };
        }
        return { valid: true, format, width, height, reason: null };
    }

    if (format === 'tiff') {
        if (buf.length < 16) {
            return { valid: false, format, width: null, height: null, reason: 'TIFF_TRUNCATED' };
        }
        const littleEndian = buf[0] === 0x49;
        const magic42 = littleEndian ? buf.readUInt16LE(2) : buf.readUInt16BE(2);
        if (magic42 !== 42) {
            return { valid: false, format, width: null, height: null, reason: 'TIFF_INVALID_VERSION' };
        }
        const ifdOffset = littleEndian ? buf.readUInt32LE(4) : buf.readUInt32BE(4);
        if (ifdOffset < 8 || (ifdOffset + 2) > buf.length) {
            return { valid: false, format, width: null, height: null, reason: 'TIFF_TRUNCATED_IFD' };
        }
        const numEntries = littleEndian ? buf.readUInt16LE(ifdOffset) : buf.readUInt16BE(ifdOffset);
        if (numEntries < 1 || numEntries > 512 || (ifdOffset + 2 + (numEntries * 12)) > buf.length) {
            return { valid: false, format, width: null, height: null, reason: 'TIFF_TRUNCATED_ENTRIES' };
        }
        let width = null;
        let height = null;
        for (let i = 0; i < numEntries; i++) {
            const entryOff = ifdOffset + 2 + (i * 12);
            const tag = littleEndian ? buf.readUInt16LE(entryOff) : buf.readUInt16BE(entryOff);
            const type = littleEndian ? buf.readUInt16LE(entryOff + 2) : buf.readUInt16BE(entryOff + 2);
            const count = littleEndian ? buf.readUInt32LE(entryOff + 4) : buf.readUInt32BE(entryOff + 4);
            if ((tag === 256 || tag === 257) && count === 1) {
                let val = null;
                if (type === 3) {
                    val = littleEndian ? buf.readUInt16LE(entryOff + 8) : buf.readUInt16BE(entryOff + 8);
                } else if (type === 4) {
                    val = littleEndian ? buf.readUInt32LE(entryOff + 8) : buf.readUInt32BE(entryOff + 8);
                }
                if (tag === 256) width = val;
                if (tag === 257) height = val;
            }
        }
        if (width === null || height === null) {
            return { valid: false, format, width, height, reason: 'TIFF_MISSING_DIMENSIONS' };
        }
        if (!areImageDimensionsWithinLimits(width, height, maxDim, maxPixels)) {
            return { valid: false, format, width, height, reason: 'IMAGE_DIMENSIONS_EXCEEDED' };
        }
        return { valid: true, format, width, height, reason: null };
    }

    return { valid: false, format, width: null, height: null, reason: 'IMAGE_UNSUPPORTED_FORMAT' };
}

function buildSsrfOptionsFromMerged(opts = {}) {
    const out = {};
    if (opts.dnsLookup) out.dnsLookup = opts.dnsLookup;
    if (opts.httpModule) out.httpModule = opts.httpModule;
    if (opts.httpsModule) out.httpsModule = opts.httpsModule;
    if (opts.signal) out.signal = opts.signal;
    return out;
}

function createTimeoutAbortError(message = 'Tempo limite excedido na extração aprimorada', code = 'ETIMEDOUT') {
    const err = new Error(message);
    err.code = code;
    err.aborted = true;
    return err;
}

function raceWithAbortSignal(promise, signal, timeoutMs) {
    const hasTimeout = Number.isInteger(timeoutMs) && timeoutMs > 0;
    if (!signal && !hasTimeout) {
        return promise;
    }
    if (signal && signal.aborted) {
        const reason = signal.reason;
        return Promise.reject(createTimeoutAbortError(
            (reason && reason.message) || 'Extração cancelada por timeout',
            (reason && reason.code) || 'ETIMEDOUT'
        ));
    }
    return new Promise((resolve, reject) => {
        let settled = false;
        let timerId = null;
        const cleanup = () => {
            if (timerId) {
                clearTimeout(timerId);
                timerId = null;
            }
            if (signal && typeof signal.removeEventListener === 'function') {
                signal.removeEventListener('abort', onAbort);
            }
        };
        const onAbort = () => {
            if (settled) return;
            settled = true;
            cleanup();
            const reason = signal && signal.reason;
            reject(createTimeoutAbortError(
                (reason && reason.message) || 'Extração cancelada por timeout',
                (reason && reason.code) || 'ETIMEDOUT'
            ));
        };
        if (signal && typeof signal.addEventListener === 'function') {
            signal.addEventListener('abort', onAbort, { once: true });
        }
        if (hasTimeout) {
            timerId = setTimeout(() => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(createTimeoutAbortError(`Extração excedeu limite de ${timeoutMs}ms`, 'ETIMEDOUT'));
            }, timeoutMs);
            if (typeof timerId.unref === 'function') timerId.unref();
        }
        Promise.resolve(promise).then(
            (val) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(val);
            },
            (err) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(err);
            }
        );
    });
}

// Puppeteer via client singleton (compartilhado com toda a plataforma)
let puppeteerClient = null;
try {
    puppeteerClient = require('./lib/puppeteer-client');
    if (puppeteerClient && puppeteerClient.isAvailable()) {
        console.log('✅ Puppeteer (via client) disponível para extração avançada');
    }
} catch (e) {
    console.log('⚠️ Puppeteer client não disponível para extração avançada');
}

// OOM Guard + Memory Utils
let isMemoryCritical = () => false;
let getMemoryUsage = () => ({ rss: 0, heapUsed: 0, heapTotal: 0 });
try {
    const _concLimit = require('./lib/concurrency-limit');
    isMemoryCritical = _concLimit.isMemoryCritical;
    getMemoryUsage = _concLimit.getMemoryUsage;
} catch (_) {}

class EnhancedContentExtractor {
    constructor(options = {}) {
        this.options = {
            maxOCRImages: options.maxOCRImages || 10,
            ocrLanguages: options.ocrLanguages || 'por+eng',
            timeout: options.timeout || 60000,
            enableOCR: options.enableOCR !== false,
            enableFloating: options.enableFloating !== false,
            enableDynamic: options.enableDynamic !== false,
            verbose: options.verbose || false,
            ...options
        };

        // Cache de workers Tesseract para performance
        this.ocrWorker = null;
        this.isInitialized = false;

        // Seletores para elementos flutuantes
        this.floatingSelectors = [
            '[style*="position: fixed"]',
            '[style*="position: sticky"]',
            '[class*="modal"]',
            '[class*="popup"]',
            '[class*="tooltip"]',
            '[class*="notification"]',
            '[class*="toast"]',
            '[class*="banner"]',
            '[class*="float"]',
            '[class*="overlay"]',
            '[class*="sticky"]',
            '[class*="fixed"]',
            '[role="dialog"]',
            '[role="tooltip"]',
            '[role="alert"]',
            '[role="alertdialog"]',
            '.modal',
            '.popup',
            '.tooltip',
            '.toast',
            '.snackbar',
            '.notification',
            '#modal',
            '#popup'
        ];

        // Seletores de conteúdo importante
        this.contentSelectors = [
            'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
            'p', 'article', 'section', 'main',
            '.content', '.text', '.description',
            '.product', '.offer', '.price',
            '.benefit', '.feature', '.bonus',
            '.testimonial', '.review', '.rating',
            '.faq', '.question', '.answer',
            '.cta', '.button-text', '.action',
            '[class*="content"]', '[class*="text"]',
            '[class*="product"]', '[class*="offer"]',
            '[class*="price"]', '[class*="benefit"]',
            '[class*="bonus"]', '[class*="feature"]',
            'li', 'span', 'div'
        ];

        console.log('🚀 EnhancedContentExtractor inicializado');
    }

    /**
     * Extração completa - método principal
     */
    async extractComplete(url, options = {}) {
        const startTime = Date.now();
        const mergedOptions = { ...this.options, ...options };
        const extSignal = mergedOptions.signal || null;
        const deadlineMs = Number.isInteger(mergedOptions.timeout) && mergedOptions.timeout > 0
            ? mergedOptions.timeout
            : 60000;
        const deadlineAt = startTime + deadlineMs;
        const remainingMs = () => Math.max(1, deadlineAt - Date.now());
        const isCancelled = () => Boolean((extSignal && extSignal.aborted) || Date.now() >= deadlineAt);

        console.log(`🔍 [ENHANCED] Iniciando extração completa: ${sanitizeLogUrl(url)}`);

        const buildAbortedComplete = (errCode = 'ETIMEDOUT', msg = 'Tempo limite excedido na extração aprimorada') => ({
            success: false,
            blocked: false,
            aborted: true,
            errorCode: errCode || 'ETIMEDOUT',
            url: '',
            dynamicText: '',
            ocrText: '',
            floatingContent: '',
            iframeContent: '',
            allImages: [],
            processedImages: 0,
            extractionTime: Date.now() - startTime,
            method: 'failed',
            errors: [msg]
        });

        const result = {
            success: true,
            url: '',
            dynamicText: '',
            ocrText: '',
            floatingContent: '',
            iframeContent: '',
            allImages: [],
            processedImages: 0,
            extractionTime: 0,
            method: 'enhanced',
            errors: []
        };

        try {
            if (isCancelled()) {
                return buildAbortedComplete('ETIMEDOUT', 'Extração aprimorada cancelada antes de iniciar');
            }

            if (mergedOptions.blocked || mergedOptions.aborted) {
                result.success = false;
                result.blocked = Boolean(mergedOptions.blocked);
                result.aborted = true;
                result.blockedCode = mergedOptions.blockedCode || (result.blocked ? 'SSRF_BLOCKED' : undefined);
                result.method = result.blocked ? 'blocked' : 'failed';
                result.errors.push(mergedOptions.error || 'Extração interrompida antes de iniciar');
                result.extractionTime = Date.now() - startTime;
                return result;
            }

            const ssrfOpts = buildSsrfOptionsFromMerged(mergedOptions);
            const targetCheck = await resolveAndVerifyPublicUrl(url, ssrfOpts);
            if (isCancelled()) {
                return buildAbortedComplete('ETIMEDOUT', 'Tempo limite excedido na extração aprimorada');
            }
            if (!targetCheck.ok) {
                result.success = false;
                result.blocked = true;
                result.aborted = true;
                result.blockedCode = targetCheck.code || 'SSRF_BLOCKED';
                result.method = 'blocked';
                result.errors.push(targetCheck.error || 'URL bloqueada por política de segurança');
                result.extractionTime = Date.now() - startTime;
                return result;
            }

            const safeUrl = targetCheck.normalizedUrl;
            result.url = safeUrl;

            // 1. Extração dinâmica com Puppeteer
            if (puppeteerClient && puppeteerClient.isAvailable() && mergedOptions.enableDynamic && !isCancelled()) {
                try {
                    const dynamicResult = await raceWithAbortSignal(
                        this._extractWithPuppeteer(safeUrl, {
                            ...mergedOptions,
                            timeout: remainingMs(),
                            signal: extSignal
                        }),
                        extSignal,
                        remainingMs()
                    );
                    if (isCancelled()) {
                        return buildAbortedComplete('ETIMEDOUT', 'Tempo limite excedido na extração dinâmica');
                    }
                    if (dynamicResult && (dynamicResult.blocked || dynamicResult.aborted)) {
                        result.success = false;
                        result.blocked = Boolean(dynamicResult.blocked);
                        result.aborted = true;
                        result.blockedCode = dynamicResult.blockedCode || 'SSRF_BLOCKED';
                        result.errorCode = dynamicResult.errorCode || dynamicResult.blockedCode;
                        result.method = result.blocked ? 'blocked' : 'failed';
                        if (result.aborted) result.url = '';
                        result.errors.push(dynamicResult.error || 'Extração dinâmica bloqueada');
                        result.extractionTime = Date.now() - startTime;
                        return result;
                    }
                    result.dynamicText = dynamicResult.text || '';
                    result.floatingContent = dynamicResult.floatingContent || '';
                    result.iframeContent = dynamicResult.iframeContent || '';
                    result.allImages = dynamicResult.images || [];
                    console.log(`✅ [ENHANCED] Extração dinâmica: ${result.dynamicText.length} chars`);
                } catch (puppeteerError) {
                    if (
                        isCancelled() ||
                        (puppeteerError && (puppeteerError.code === 'ETIMEDOUT' || puppeteerError.name === 'TimeoutError' || puppeteerError.aborted))
                    ) {
                        if (puppeteerError && puppeteerError.blocked) {
                            result.success = false;
                            result.blocked = true;
                            result.aborted = true;
                            result.blockedCode = puppeteerError.code || 'SSRF_BLOCKED';
                            result.errorCode = puppeteerError.code || 'SSRF_BLOCKED';
                            result.method = 'blocked';
                            result.url = '';
                            result.errors.push(`Puppeteer: ${puppeteerError.message}`);
                            result.extractionTime = Date.now() - startTime;
                            return result;
                        }
                        return buildAbortedComplete(
                            (puppeteerError && puppeteerError.code && puppeteerError.code !== 'TimeoutError') ? puppeteerError.code : 'ETIMEDOUT',
                            'Tempo limite excedido na extração dinâmica'
                        );
                    }
                    console.warn(`⚠️ [ENHANCED] Puppeteer falhou: ${puppeteerError.message}`);
                    result.errors.push(`Puppeteer: ${puppeteerError.message}`);
                }
            }

            if (isCancelled()) {
                return buildAbortedComplete('ETIMEDOUT', 'Tempo limite excedido na extração aprimorada');
            }

            // 2. Fallback: Extração básica se Puppeteer falhou ou ficou indisponível
            if (!result.dynamicText && !result.blocked && !result.aborted) {
                try {
                    const basicResult = await this._extractBasic(safeUrl, {
                        ...mergedOptions,
                        timeout: Math.min(30000, remainingMs()),
                        signal: extSignal
                    });
                    if (isCancelled()) {
                        return buildAbortedComplete('ETIMEDOUT', 'Tempo limite excedido na extração básica');
                    }
                    if (basicResult && (basicResult.blocked || basicResult.aborted)) {
                        result.success = false;
                        result.blocked = Boolean(basicResult.blocked);
                        result.aborted = true;
                        result.blockedCode = basicResult.blockedCode || 'SSRF_BLOCKED';
                        result.errorCode = basicResult.code || basicResult.blockedCode;
                        result.method = result.blocked ? 'blocked' : 'failed';
                        result.url = '';
                        result.errors.push(basicResult.error || 'Extração básica interrompida');
                        result.extractionTime = Date.now() - startTime;
                        return result;
                    }
                    result.dynamicText = basicResult.text || '';
                    result.allImages = basicResult.images || [];
                    if (basicResult.finalUrl) {
                        result.url = basicResult.finalUrl;
                    }
                } catch (basicError) {
                    if (
                        isCancelled() ||
                        (basicError && (basicError.blocked || basicError.aborted || basicError.code === 'ETIMEDOUT'))
                    ) {
                        if (basicError && basicError.blocked) {
                            result.success = false;
                            result.blocked = true;
                            result.aborted = true;
                            result.blockedCode = basicError.code || 'SSRF_BLOCKED';
                            result.errorCode = basicError.code || 'SSRF_BLOCKED';
                            result.method = 'blocked';
                            result.url = '';
                            result.errors.push(`Basic: ${basicError.message}`);
                            result.extractionTime = Date.now() - startTime;
                            return result;
                        }
                        return buildAbortedComplete(
                            (basicError && basicError.code) || 'ETIMEDOUT',
                            (basicError && basicError.message) || 'Extração básica interrompida por timeout'
                        );
                    }
                    console.warn(`⚠️ [ENHANCED] Extração básica falhou: ${basicError.message}`);
                    result.errors.push(`Basic: ${basicError.message}`);
                }
            }

            // Interromper antes de OCR se houve bloqueio ou aborto em etapas anteriores
            if (isCancelled() || result.blocked || result.aborted) {
                if (isCancelled()) {
                    return buildAbortedComplete('ETIMEDOUT', 'Tempo limite excedido antes do OCR');
                }
                result.success = false;
                result.allImages = [];
                result.extractionTime = Date.now() - startTime;
                return result;
            }

            // 3. OCR em imagens — CONDICIONAL (só se memória OK, texto insuficiente e sem bloqueio)
            const _hasEnoughText = (result.dynamicText || '').length > 300;
            const _ocrSafe = !isMemoryCritical(400) && !_hasEnoughText;
            if (mergedOptions.enableOCR && result.allImages.length > 0 && _ocrSafe) {
                try {
                    const ocrResult = await this._extractImageTexts(
                        result.allImages,
                        mergedOptions.maxOCRImages,
                        {
                            ...mergedOptions,
                            timeout: remainingMs(),
                            ocrTimeout: Math.min(mergedOptions.ocrTimeout || 15000, remainingMs()),
                            signal: extSignal
                        }
                    );
                    if (isCancelled() || (ocrResult && ocrResult.aborted)) {
                        return buildAbortedComplete('ETIMEDOUT', 'Tempo limite excedido durante OCR');
                    }
                    result.ocrText = ocrResult.text || '';
                    result.processedImages = ocrResult.processedCount || 0;
                    console.log(`✅ [ENHANCED] OCR: ${result.processedImages} imagens → ${result.ocrText.length} chars`);
                } catch (ocrError) {
                    if (isCancelled() || (ocrError && (ocrError.aborted || ocrError.code === 'ETIMEDOUT'))) {
                        return buildAbortedComplete('ETIMEDOUT', 'Tempo limite excedido durante OCR');
                    }
                    console.warn(`⚠️ [ENHANCED] OCR falhou: ${ocrError.message}`);
                    result.errors.push(`OCR: ${ocrError.message}`);
                }
            } else if (!_ocrSafe && mergedOptions.enableOCR) {
                console.log(`[ENHANCED] ⏩ OCR skipped (textLen=${(result.dynamicText||'').length}, memCritical=${isMemoryCritical(400)})`);
            }

        } catch (error) {
            if (isCancelled() || (error && (error.aborted || error.code === 'ETIMEDOUT'))) {
                return buildAbortedComplete((error && error.code) || 'ETIMEDOUT', (error && error.message) || 'Tempo limite excedido');
            }
            console.error(`❌ [ENHANCED] Erro geral: ${error.message}`);
            result.success = false;
            if (error && error.blocked) {
                result.blocked = true;
                result.aborted = true;
                result.blockedCode = error.code || 'SSRF_BLOCKED';
            }
            result.errors.push(error.message);
        }

        result.extractionTime = Date.now() - startTime;
        console.log(`🏁 [ENHANCED] Concluído em ${result.extractionTime}ms`);

        return result;
    }

    /**
     * Extração com Puppeteer para conteúdo dinâmico
     */
    async _extractWithPuppeteer(url, options = {}) {
        const ssrfOpts = buildSsrfOptionsFromMerged(options);
        const targetCheck = await resolveAndVerifyPublicUrl(url, ssrfOpts);
        if (!targetCheck.ok) {
            const err = new Error(targetCheck.error || 'URL bloqueada por política de segurança');
            err.blocked = true;
            err.aborted = true;
            err.code = targetCheck.code || 'SSRF_BLOCKED';
            throw err;
        }
        url = targetCheck.normalizedUrl;

        if (!puppeteerClient || !puppeteerClient.isAvailable()) {
            throw new Error('Puppeteer não disponível');
        }

        // 🛡️ OOM GUARD — Checar ANTES de abrir página
        if (isMemoryCritical(350)) {
            const mem = getMemoryUsage();
            console.warn(`[OOM-GUARD] ⚠️ Memória alta (${mem.rss}MB) — pulando Enhanced Puppeteer`);
            throw new Error(`OOM-GUARD: memória ${mem.rss}MB > 350MB`);
        }

        let page = null;
        let abortHandler = null;
        const ppSignal = options.signal || null;
        const _startTime = Date.now();
        try {
            if (ppSignal && ppSignal.aborted) {
                throw createTimeoutAbortError('Extração dinâmica cancelada antes de abrir navegador', 'ETIMEDOUT');
            }
            const browser = await puppeteerClient.getBrowser();
            if (!browser) {
                throw new Error('Browser não disponível (circuit breaker ou falha de init)');
            }

            page = await browser.newPage();
            if (ppSignal && typeof ppSignal.addEventListener === 'function') {
                abortHandler = () => {
                    if (page) {
                        const closingPage = page;
                        page = null;
                        Promise.resolve(closingPage.close()).catch(() => {});
                    }
                };
                ppSignal.addEventListener('abort', abortHandler, { once: true });
            }

            // Viewport compacto (economia de memória)
            await page.setViewport({ width: 1280, height: 800 });
            await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

            // 🔴 BLOQUEIO AGRESSIVO — imagens + stylesheet + font + media + contenção SSRF (A7-B2B)
            await page.setRequestInterception(true);
            const _ssrfHandler = require('./lib/puppeteer-ssrf-interceptor').createSsrfInterceptionHandler();
            page.on('request', _ssrfHandler);

            // Navegar (timeout agressivo; page.goto do Puppeteer não aceita AbortSignal nativo, fechado cooperativamente em abortHandler)
            await page.goto(url, {
                waitUntil: 'domcontentloaded',
                timeout: Math.min(10000, Number.isInteger(options.timeout) && options.timeout > 0 ? options.timeout : 10000)
            });
            if (ppSignal && ppSignal.aborted) {
                throw createTimeoutAbortError('Extração dinâmica cancelada após navegação', 'ETIMEDOUT');
            }

            // Event-driven wait (substitui delay fixo de 2s)
            await page.waitForFunction(
                () => document.readyState === 'complete',
                { timeout: 3000 }
            ).catch(() => {});

            // Scroll leve — máximo 30% da página (substitui 10000px)
            await page.evaluate(() => {
                const maxScroll = Math.min(document.body.scrollHeight * 0.3, 2000);
                window.scrollTo(0, maxScroll);
            });
            // Micro-wait pós-scroll cancelável sem vazar timer
            await raceWithAbortSignal(new Promise(resolve => {
                const t = setTimeout(resolve, 500);
                if (typeof t.unref === 'function') t.unref();
            }), ppSignal, 600);
            if (ppSignal && ppSignal.aborted) {
                throw createTimeoutAbortError('Extração dinâmica cancelada durante scroll', 'ETIMEDOUT');
            }

            // 🔴 STREAMING EXTRACTION — Coleta limitada DURANTE o loop
            // Sem innerText (evita layout recalc), sem getComputedStyle (caro)
            // Hard cap: 150 items, 300 chars por item, early break
            const pageContent = await page.evaluate((contentSelectors) => {
                // Remover scripts e estilos (limpeza rápida)
                document.querySelectorAll('script, style, noscript').forEach(el => el.remove());

                const MAX_ITEMS = 150;
                const MAX_CHARS = 300;
                const texts = [];
                const seen = new Set();

                // Seletores prioritários primeiro (h1-h6, p, article)
                const prioritySelectors = contentSelectors.slice(0, 12);

                for (const selector of prioritySelectors) {
                    if (texts.length >= MAX_ITEMS) break; // 🔴 EARLY ABORT
                    try {
                        const els = document.querySelectorAll(selector);
                        for (let i = 0; i < els.length && texts.length < MAX_ITEMS; i++) {
                            const el = els[i];
                            // textContent (não innerText!) — evita layout recalculation
                            const raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
                            if (raw.length > 20 && raw.length < 2000 && !seen.has(raw)) {
                                seen.add(raw);
                                texts.push(raw.slice(0, MAX_CHARS));
                            }
                        }
                    } catch (_) {}
                }

                // Body text length (sem armazenar a string inteira)
                const bodyLen = (document.body.textContent || '').length;

                return { texts, bodyLength: bodyLen };
            }, this.contentSelectors);

            // 🔴 SHORT-CIRCUIT — Se já tem conteúdo suficiente, skip floating/iframe
            let floatingContent = '';
            let iframeContent = '';
            const _hasEnough = pageContent.texts.length > 50;

            if (!_hasEnough) {
                // Só roda se conteúdo insuficiente (economia massiva em SPAs)
                floatingContent = await this._extractFloatingElements(page);
                iframeContent = await this._extractIframeContent(page);
            } else {
                console.log(`[ENHANCED] ⏩ Skip floating/iframe — ${pageContent.texts.length} textos já coletados`);
            }
            if (ppSignal && ppSignal.aborted) {
                throw createTimeoutAbortError('Extração dinâmica cancelada antes de coletar imagens', 'ETIMEDOUT');
            }

            // Coletar URLs de imagens
            // Coletar URLs de imagens (limitado a 10, early break)
            const images = await page.evaluate(() => {
                const imgUrls = [];
                const imgs = document.querySelectorAll('img');
                for (let i = 0; i < imgs.length && imgUrls.length < 10; i++) {
                    const img = imgs[i];
                    const src = img.src || img.getAttribute('data-src') || img.getAttribute('data-lazy-src');
                    if (src && src.startsWith('http') && !src.includes('data:')) {
                        const width = img.naturalWidth || img.width || 100;
                        const height = img.naturalHeight || img.height || 100;
                        if (width > 50 && height > 50) {
                            imgUrls.push({ src, alt: (img.alt || '').slice(0, 60), width, height });
                        }
                    }
                }
                return imgUrls;
            });

            // 🚀 WIDGET WA DETECTION — Detectar WhatsApp no DOM renderizado
            // Cobre widgets injetados pós-render (classe universal, não por domínio)
            // 🔴 Payload reduzido: retorna só url+visible, max 20 items
            let detectedWhatsAppLinks = [];
            try {
                detectedWhatsAppLinks = await page.evaluate(() => {
                    const results = [];
                    const seen = new Set();

                    // 📉 PASSE 1: document.links (coleção nativa — zero custo de traversal)
                    // Muito mais leve que querySelectorAll em páginas grandes
                    for (const link of document.links) {
                        const href = (link.href || '').trim();
                        if (!href || seen.has(href)) continue;
                        const lower = href.toLowerCase();
                        if (!lower.includes('wa.me') && !lower.includes('whatsapp.com')) continue;
                        seen.add(href);

                        const rect = link.getBoundingClientRect();
                        const visible = rect.width > 0 && rect.height > 0;
                        const aboveFold = rect.top < window.innerHeight;

                        // Detectar fixed/sticky (max 3 níveis — economia)
                        let isFixed = false;
                        try {
                            let p = link;
                            for (let i = 0; i < 3 && p; i++) {
                                const cs = window.getComputedStyle(p);
                                if (cs.position === 'fixed' || cs.position === 'sticky') {
                                    isFixed = true; break;
                                }
                                p = p.parentElement;
                            }
                        } catch (_) {}

                        const text = (link.textContent || '').trim().substring(0, 60);
                        results.push({ href, text, visible, aboveFold, isFixed });
                    }

                    // PASSE 2: iframes com WA (document.links não cobre)
                    try {
                        document.querySelectorAll('iframe[src*="whatsapp"], iframe[src*="wa.me"]').forEach(el => {
                            const src = (el.src || '').trim();
                            if (src && !seen.has(src)) {
                                seen.add(src);
                                results.push({ href: src, text: '[iframe]', visible: true, aboveFold: false, isFixed: false });
                            }
                        });
                    } catch (_) {}

                    // 🔴 Retorna só o essencial, limitado a 20
                    return results.slice(0, 20);
                });

                if (detectedWhatsAppLinks.length > 0) {
                    console.log(`📱 [ENHANCED-WA] ${detectedWhatsAppLinks.length} links WhatsApp detectados no DOM renderizado`);
                }
            } catch (waDetectErr) {
                console.warn('📱 [ENHANCED-WA] Erro na detecção (sem impacto):', waDetectErr.message);
            }
            if (ppSignal && ppSignal.aborted) {
                throw createTimeoutAbortError('Extração dinâmica cancelada antes de retornar resultado', 'ETIMEDOUT');
            }

            return {
                text: pageContent.texts.join('\n\n'),
                floatingContent: floatingContent,
                iframeContent: iframeContent,
                images: images,
                whatsappLinks: detectedWhatsAppLinks
            };

        } finally {
            if (ppSignal && abortHandler && typeof ppSignal.removeEventListener === 'function') {
                ppSignal.removeEventListener('abort', abortHandler);
            }
            // 🧹 Liberação agressiva — fechar página + anular referência
            if (page) {
                try {
                    await page.close();
                    page = null;
                } catch (e) { }
            }
        }
    }

    /**
     * Scroll completo da página para carregar conteúdo lazy
     */
    async _scrollPage(page) {
        await page.evaluate(async () => {
            await new Promise((resolve) => {
                let totalHeight = 0;
                const distance = 300;
                const maxScroll = 10000; // Limite de scroll

                const timer = setInterval(() => {
                    const scrollHeight = document.body.scrollHeight;
                    window.scrollBy(0, distance);
                    totalHeight += distance;

                    if (totalHeight >= scrollHeight || totalHeight >= maxScroll) {
                        // Voltar ao topo
                        window.scrollTo(0, 0);
                        clearInterval(timer);
                        resolve();
                    }
                }, 100);
            });
        });
    }

    /**
     * Extrair conteúdo de elementos flutuantes
     */
    async _extractFloatingElements(page) {
        try {
            const floatingContent = await page.evaluate((selectors) => {
                const texts = [];
                const seenTexts = new Set();

                selectors.forEach(selector => {
                    try {
                        document.querySelectorAll(selector).forEach(el => {
                            const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
                            if (text && text.length > 10 && text.length < 1000 && !seenTexts.has(text)) {
                                seenTexts.add(text);
                                texts.push(text);
                            }
                        });
                    } catch (e) { }
                });

                return texts.join('\n\n');
            }, this.floatingSelectors);

            return floatingContent;
        } catch (error) {
            console.warn('Erro ao extrair elementos flutuantes:', error.message);
            return '';
        }
    }

    /**
     * Extrair conteúdo de iframes (same-origin)
     */
    async _extractIframeContent(page) {
        try {
            const frames = page.frames();
            const iframeTexts = [];

            for (const frame of frames) {
                if (frame === page.mainFrame()) continue;

                try {
                    const frameContent = await frame.evaluate(() => {
                        const text = (document.body?.textContent || '').replace(/\s+/g, ' ').trim();
                        return text.length > 20 && text.length < 5000 ? text : '';
                    });

                    if (frameContent) {
                        iframeTexts.push(frameContent);
                    }
                } catch (e) {
                    // Cross-origin frames não podem ser acessados - isso é esperado
                }
            }

            return iframeTexts.join('\n\n');
        } catch (error) {
            console.warn('Erro ao extrair iframes:', error.message);
            return '';
        }
    }

    /**
     * Extração básica sem Puppeteer (fallback protegido via safeFetchPublicUrl)
     */
    async _extractBasic(url, options = {}) {
        const mergedOpts = { ...this.options, ...options };
        const fetchFn = mergedOpts.safeFetchPublicUrl || safeFetchPublicUrl;
        const ssrfOpts = buildSsrfOptionsFromMerged(mergedOpts);
        const basicTimeout = Number.isInteger(mergedOpts.timeout) && mergedOpts.timeout > 0
            ? Math.min(30000, mergedOpts.timeout)
            : 30000;

        if (mergedOpts.signal && mergedOpts.signal.aborted) {
            throw createTimeoutAbortError('Extração básica cancelada por timeout', 'ETIMEDOUT');
        }

        const fetchResult = await raceWithAbortSignal(
            fetchFn(url, {
                ...ssrfOpts,
                timeout: basicTimeout,
                maxRedirects: 5,
                maxBytes: mergedOpts.maxBasicBytes || (5 * 1024 * 1024),
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                    'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8'
                }
            }),
            mergedOpts.signal || null,
            basicTimeout
        );

        if (mergedOpts.signal && mergedOpts.signal.aborted) {
            throw createTimeoutAbortError('Extração básica cancelada por timeout', 'ETIMEDOUT');
        }

        if (!fetchResult || !fetchResult.ok) {
            const err = new Error((fetchResult && fetchResult.error) || 'Falha na extração básica');
            err.blocked = Boolean(fetchResult && fetchResult.blocked);
            err.aborted = Boolean(fetchResult && fetchResult.abortFallbacks);
            err.code = (fetchResult && fetchResult.code) || 'BASIC_EXTRACTION_FAILED';
            throw err;
        }

        const effectiveUrl = fetchResult.finalUrl || url;
        const html = typeof fetchResult.data === 'string' ? fetchResult.data : '';
        const $ = cheerio.load(html);
        $('script, style, noscript').remove();

        const texts = [];
        const seenTexts = new Set();

        this.contentSelectors.forEach(selector => {
            $(selector).each((i, el) => {
                const text = $(el).text().replace(/\s+/g, ' ').trim();
                if (text && text.length > 5 && text.length < 2000 && !seenTexts.has(text)) {
                    seenTexts.add(text);
                    texts.push(text);
                }
            });
        });

        // Coletar apenas URLs HTTP/HTTPS públicas válidas de imagens
        const images = [];
        $('img').each((i, el) => {
            const rawSrc = ($(el).attr('src') || $(el).attr('data-src') || $(el).attr('data-lazy-src') || '').trim();
            if (!rawSrc || /^data:/i.test(rawSrc)) return;
            let resolvedSrc;
            try {
                resolvedSrc = new URL(rawSrc, effectiveUrl).toString();
            } catch (_) {
                return;
            }
            const imgSyntax = validatePublicHttpUrlSyntax(resolvedSrc);
            if (!imgSyntax.valid) return;
            if (/\.svg(?:$|\?)/i.test(imgSyntax.parsedUrl.pathname || '')) return;

            images.push({
                src: imgSyntax.normalizedUrl,
                alt: $(el).attr('alt') || ''
            });
        });

        return {
            finalUrl: effectiveUrl,
            text: texts.join('\n\n'),
            images: images.slice(0, 50) // Limitar quantidade
        };
    }

    /**
     * Extração de texto de imagens usando OCR
     */
    async _extractImageTexts(images, maxImages = 10, options = {}) {
        const mergedOpts = { ...this.options, ...options };
        if (mergedOpts.blocked || mergedOpts.aborted) {
            return { text: '', processedCount: 0, blocked: Boolean(mergedOpts.blocked) };
        }

        if (!images || images.length === 0) {
            return { text: '', processedCount: 0 };
        }

        console.log(`📸 [OCR] Processando até ${maxImages} de ${images.length} imagens`);

        // Filtrar e priorizar imagens maiores (excluindo SVG, ícones e URLs inválidas/privadas)
        const sortedImages = [...images]
            .filter(img => {
                if (!img || typeof img.src !== 'string') return false;
                const lower = img.src.toLowerCase();
                if (lower.includes('.svg') || lower.includes('icon')) return false;
                return validatePublicHttpUrlSyntax(img.src).valid;
            })
            .sort((a, b) => {
                const areaA = (a.width || 100) * (a.height || 100);
                const areaB = (b.width || 100) * (b.height || 100);
                return areaB - areaA;
            })
            .slice(0, maxImages);

        const ocrResults = [];
        let processedCount = 0;

        for (const image of sortedImages) {
            if (mergedOpts.signal && mergedOpts.signal.aborted) {
                return { text: '', processedCount: 0, aborted: true, errorCode: 'ETIMEDOUT' };
            }
            try {
                const result = await this._processOCR(image.src, mergedOpts);
                if (mergedOpts.signal && mergedOpts.signal.aborted) {
                    return { text: '', processedCount: 0, aborted: true, errorCode: 'ETIMEDOUT' };
                }
                if (result && result.length > 10) {
                    ocrResults.push(result);
                    processedCount++;
                }
            } catch (error) {
                if (error && (error.aborted || error.code === 'ETIMEDOUT')) {
                    throw error;
                }
                // Silently skip failed images
                if (this.options.verbose) {
                    console.warn(`OCR falhou para ${sanitizeLogUrl(image.src)}: ${error.message}`);
                }
            }
        }

        return {
            text: ocrResults.join('\n\n'),
            processedCount: processedCount
        };
    }

    /**
     * Processar OCR em uma única imagem (download binário validado pelo guard SSRF + MIME + magic bytes)
     */
    async _processOCR(imageUrl, options = {}) {
        try {
            const mergedOpts = { ...this.options, ...options };
            if (mergedOpts.blocked || mergedOpts.aborted || (mergedOpts.signal && mergedOpts.signal.aborted)) {
                return '';
            }

            const imgSyntax = validatePublicHttpUrlSyntax(imageUrl);
            if (!imgSyntax.valid) {
                return '';
            }

            const pathnameLower = (imgSyntax.parsedUrl.pathname || '').toLowerCase();
            if (pathnameLower.endsWith('.svg')) {
                return '';
            }

            const maxBytes = Number.isInteger(mergedOpts.maxImageBytes) && mergedOpts.maxImageBytes > 0
                ? mergedOpts.maxImageBytes
                : MAX_OCR_IMAGE_BYTES;
            const fetchFn = mergedOpts.safeFetchPublicUrl || safeFetchPublicUrl;
            const ssrfOpts = buildSsrfOptionsFromMerged(mergedOpts);
            const ocrTimeout = Number.isInteger(mergedOpts.ocrTimeout) && mergedOpts.ocrTimeout > 0
                ? mergedOpts.ocrTimeout
                : 15000;

            // Baixar imagem via safeFetchPublicUrl com responseType: 'buffer' (DNS pinning + verificação de IP/redirect/bytes)
            const response = await raceWithAbortSignal(
                fetchFn(imgSyntax.normalizedUrl, {
                    ...ssrfOpts,
                    responseType: 'buffer',
                    maxBytes,
                    maxRedirects: 3,
                    timeout: ocrTimeout,
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                        'Accept': 'image/png,image/jpeg,image/webp,image/gif,image/bmp,image/tiff;q=0.9,*/*;q=0.1'
                    }
                }),
                mergedOpts.signal || null,
                ocrTimeout
            );

            if (mergedOpts.signal && mergedOpts.signal.aborted) {
                return '';
            }
            if (!response || !response.ok) {
                return '';
            }

            const imageBuffer = response.data;
            if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0 || imageBuffer.length > maxBytes) {
                return '';
            }

            // Rejeitar SVG e tipos não incluídos na allowlist raster estrita
            const mime = normalizeContentType(response.headers && response.headers['content-type']);
            if (!mime || mime.includes('svg')) {
                return '';
            }

            const expectedRasterType = ALLOWED_RASTER_MIME_MAP.get(mime);
            if (!expectedRasterType) {
                return '';
            }

            // Validar assinatura real, estrutura mínima, ausência de markup e limites de dimensão/pixels antes do OCR
            const structureCheck = validateRasterImageBuffer(imageBuffer, expectedRasterType, {
                maxBytes,
                maxImageDimension: mergedOpts.maxImageDimension,
                maxImagePixels: mergedOpts.maxImagePixels
            });
            if (!structureCheck.valid) {
                return '';
            }

            if (isMemoryCritical(400)) {
                return '';
            }

            if (mergedOpts.signal && mergedOpts.signal.aborted) {
                return '';
            }

            // Usar caminho local para traineddata se disponível
            const langPath = path.join(__dirname);
            const recognizeFn = typeof mergedOpts.tesseractRecognize === 'function'
                ? mergedOpts.tesseractRecognize
                : Tesseract.recognize.bind(Tesseract);

            // Processar com Tesseract.
            // Limitação nativa conhecida: Tesseract.js não aceita AbortSignal nem cancelamento de worker em voo;
            // raceWithAbortSignal interrompe a espera no timeout/abort e o descarte abaixo impede uso de retorno tardio.
            const recognizePromise = Promise.resolve(recognizeFn(
                imageBuffer,
                mergedOpts.ocrLanguages || this.options.ocrLanguages,
                {
                    langPath: langPath,
                    logger: mergedOpts.verbose ? console.log : () => { }
                }
            ));
            recognizePromise.catch(() => {});
            const result = await raceWithAbortSignal(
                recognizePromise,
                mergedOpts.signal || null,
                ocrTimeout
            );

            if (mergedOpts.signal && mergedOpts.signal.aborted) {
                return '';
            }

            // Limpar e retornar texto
            const rawOcrText = (result && result.data && result.data.text) || '';
            const text = rawOcrText
                .replace(/\s+/g, ' ')
                .replace(/[^\w\sáéíóúâêîôûãõçàèìòùäëïöüÁÉÍÓÚÂÊÎÔÛÃÕÇÀÈÌÒÙÄËÏÖÜ.,!?:;()@#$%&*+-='"]/g, '')
                .trim();

            return text.length > 5 ? text : '';

        } catch (error) {
            if (this.options.verbose) {
                console.warn(`OCR erro: ${error.message}`);
            }
            return '';
        }
    }

    /**
     * Método de teste para OCR
     */
    async testOCR(testImageUrl = 'https://tesseract.projectnaptha.com/img/eng_bw.png') {
        console.log('🧪 Testando OCR...');
        try {
            const result = await this._processOCR(testImageUrl);
            console.log(`✅ OCR Teste resultado: "${result.substring(0, 100)}..."`);
            return { success: true, text: result };
        } catch (error) {
            console.error(`❌ OCR Teste falhou: ${error.message}`);
            return { success: false, error: error.message };
        }
    }

    /**
     * Limpar recursos
     */
    async cleanup() {
        if (this.ocrWorker) {
            try {
                await this.ocrWorker.terminate();
            } catch (e) { }
            this.ocrWorker = null;
        }
    }
}

// Singleton para uso global
let globalExtractor = null;

function getEnhancedExtractor(options = {}) {
    if (!globalExtractor) {
        globalExtractor = new EnhancedContentExtractor(options);
    }
    return globalExtractor;
}

module.exports = {
    EnhancedContentExtractor,
    getEnhancedExtractor,
    MAX_OCR_IMAGE_BYTES,
    MAX_OCR_IMAGE_DIMENSION,
    MAX_OCR_IMAGE_PIXELS,
    ALLOWED_RASTER_MIME_MAP,
    detectRasterImageSignature,
    validateRasterImageBuffer
};
