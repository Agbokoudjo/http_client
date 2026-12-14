/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 * Phone: +229 0167 25 18 86
 * LinkedIn: https://www.linkedin.com/in/internationales-web-services-120520193/
 * Github: https://github.com/Agbokoudjo/form_validator
 * Company: INTERNATIONALES WEB APPS & SERVICES
 *
 * For more information, please feel free to contact the author.
 */

export function isClientError(statusCode: number): boolean {
    return statusCode >= 400 && statusCode < 500;
}

export function isServerError(statusCode: number): boolean {
    return statusCode >= 500 && statusCode < 600;
}

export function isHTMLResponse(contentTypeResponse: string = ""): boolean {
    return contentTypeResponse !== ""
        && contentTypeResponse.match(/^(?:text\/([^\s;,]+\b)?html|application\/xhtml\+xml)\b/) !== null
}

export function isJSONResponse(contentTypeResponse: string = ""): boolean {
    const contentType = contentTypeResponse.trim().toLowerCase();
    return contentType !== ""
        && (["application/json",
            "application/ld+json",
            "application/problem+json",
            "application/vnd.api+json"].some((type) => contentType.startsWith(type))
            || contentType.includes("json")
            || contentType.endsWith("+json"));
}

export async function responseJson(response:Response):Promise<any>{
    // An empty body without Content-Length (chunked, proxies) is not an error:
    // same result as the Content-Length: 0 case above.
    const raw = await response.text();
    return raw === '' ? '' : JSON.parse(raw)
}

/**
 * Returns the media type of a response, lowercased and without parameters.
 *
 * @param response - The fetch response to inspect.
 * @returns The media type (e.g. `"application/xml"`), or an empty string when
 * the header is missing or `Content-Length` is `0`.
 */
export function responseContentType(response: Response): string {
  if (response.headers.get('content-length') === '0') return '';
  const contentType = response.headers.get('content-type') ?? '';
  return contentType.split(';')[0]?.trim().toLowerCase() ?? '';
}

/**
 * Checks whether a media type denotes XML (RFC 7303).
 *
 * @param mime - A lowercased media type without parameters,
 * as returned by `responseContentType`.
 * @returns `true` for `application/xml`, `text/xml` and any `+xml` suffix.
 */
export function isXmlContentType(mime: string): boolean {
  return mime === 'application/xml' || mime === 'text/xml' || mime.endsWith('+xml');
}

/**
 * Extracts the `charset` parameter from the `Content-Type` header.
 *
 * @param response - The fetch response to inspect.
 * @returns The lowercased charset, or an empty string when none is declared.
 */
export function responseCharset(response: Response): string {
    const contentType = response.headers.get('content-type') ?? '';
    return /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1]?.toLowerCase() ?? '';
}

/**
 * Detects the encoding from a byte order mark (BOM).
 *
 * @param bytes - The raw response body.
 * @returns `"utf-8"`, `"utf-16be"`, `"utf-16le"`, or an empty string when
 * there is no BOM.
 */
function detectBom(bytes: Uint8Array): string {
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
    return '';
}

/**
 * Reads the `encoding` attribute of the XML declaration.
 * Only the first 200 bytes are inspected.
 *
 * @param bytes - The raw response body.
 * @returns The declared encoding, or an empty string when absent.
 */
function xmlDeclarationEncoding(bytes: Uint8Array): string {
    const head = String.fromCharCode(...bytes.subarray(0, 200));
    return /^<\?xml\s[^>]*?encoding\s*=\s*["']([\w.:-]+)["']/.exec(head)?.[1] ?? '';
}

/**
 * Detects UTF-16 without a BOM from the byte pattern of a leading `<`.
 *
 * @param bytes - The raw response body.
 * @returns `"utf-16le"`, `"utf-16be"`, or an empty string.
 */
function detectUtf16WithoutBom(bytes: Uint8Array): string {
    if (bytes[0] === 0x3c && bytes[1] === 0x00) return 'utf-16le';
    if (bytes[0] === 0x00 && bytes[1] === 0x3c) return 'utf-16be';
    return '';
}

/**
 * Creates a decoder for the first supported charset.
 *
 * Empty and unknown labels are skipped.
 *
 * @param charsets - Candidate charsets, in order of priority.
 * @returns A decoder for the first supported candidate, or a UTF-8 decoder.
 */
function createDecoder(...charsets: string[]): TextDecoder {
    for (const charset of charsets) {
        if (!charset) continue;
        try {
            return new TextDecoder(charset);
        } catch {
           // unknown encoding: trying the next one
        }
    }

    return new TextDecoder('utf-8');
}

/**
 * Reads a response body as text using the most reliable encoding available.
 *
 * Priority: BOM, BOM-less UTF-16 pattern, `Content-Type` charset,
 * XML declaration, then UTF-8. This consumes the response body.
 *
 * @param response - The fetch response to read.
 * @returns The decoded body.
 */
async function readXmlText(response: Response): Promise<string> {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return createDecoder(
        detectBom(bytes),
        detectUtf16WithoutBom(bytes),
        responseCharset(response),
        xmlDeclarationEncoding(bytes),
    ).decode(bytes);
}

/**
 * Reads a response body and parses it into an XML document.
 *
 * Works in browsers (native `DOMParser`) and in Node.js (`@xmldom/xmldom`).
 * DOCTYPE declarations are rejected. In Node.js, only the DOM methods provided
 * by `@xmldom/xmldom` are available (`querySelector` is not).
 *
 * @param response - The fetch response. Its body must not have been read yet.
 * @returns The parsed document, or an empty string when the body is empty.
 * @throws {SyntaxError} If the response is not XML, contains a DOCTYPE,
 * or is not well-formed.
 */
export async function responseXml(response: Response): Promise<XMLDocument | ''> {
    const raw = await readXmlText(response);
    if (raw === '') return '';

    const mime = responseContentType(response);
    if (!isXmlContentType(mime)) {
        throw new SyntaxError(`Expected an XML response, received "${mime || 'unknown content-type'}"`);
    }

    if (/<!DOCTYPE/i.test(raw)) {
        throw new SyntaxError('DOCTYPE is not allowed in XML responses');
    }

    const { SyntaxValidator } = await import('fast-xml-validator');
    try {
        SyntaxValidator.validate(raw); 
    } catch (error) {
        throw new SyntaxError(`Invalid XML: ${error instanceof Error ? error.message : String(error)}`);
    }

    const document = await parseXmlDocument(raw);
    if (document.getElementsByTagName('parsererror').length > 0) {
        throw new SyntaxError('Invalid XML document');
    }
    return document as XMLDocument;
}

/**
 * Parses an XML string with the parser available in the current environment.
 *
 * Note: the native `DOMParser` does not throw on invalid XML; it returns a
 * document containing a `parsererror` element that the caller must check.
 *
 * @param raw - The decoded XML source.
 * @returns The parsed document.
 * @throws {SyntaxError} In Node.js, if the parser reports an error.
 */
async function parseXmlDocument(raw: string): Promise<Document> {
    if (typeof globalThis.DOMParser !== 'undefined') {
        return new globalThis.DOMParser().parseFromString(raw, 'application/xml');
    }

    const { DOMParser: NodeDOMParser } = await import('@xmldom/xmldom');
    try {
        const parser = new NodeDOMParser({
            onError: (level, message) => {
                if (level !== 'warning') throw new Error(message);
            },
        });
        return parser.parseFromString(raw, 'application/xml') as unknown as Document;
    } catch (error) {
        throw new SyntaxError(`Invalid XML: ${error instanceof Error ? error.message : String(error)}`);
    }
}

export type MappedHttpStatus = 'success' | 'info' | 'warning' | 'error' | 'redirect';

export function mapStatusToResponseType(statusCode: number): MappedHttpStatus {
    if (statusCode >= 200 && statusCode < 300) return 'success';
    if (statusCode >= 100 && statusCode < 200) return 'info';
    if (statusCode >= 300 && statusCode < 400) return 'redirect';
    return 'error';
}

export const hasProperty = (obj: object, prop: string | number | symbol): boolean => {
    // Check for modern support (The future standard)
    if (typeof Object.hasOwn === 'function') {
        return Object.hasOwn(obj, prop);
    }

    // Fallback for older environments (The secure method)
    return Object.prototype.hasOwnProperty.call(obj, prop);
};