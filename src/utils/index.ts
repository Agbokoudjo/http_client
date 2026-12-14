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

export function responseContentType(response: Response): string {
  if (response.headers.get('content-length') === '0') return '';
  const contentType = response.headers.get('content-type') ?? '';
  return contentType.split(';')[0]?.trim().toLowerCase() ?? '';
}

/** application/xml, text/xml and all suffix +xml (RFC 7303). */
export function isXmlContentType(mime: string): boolean {
  return mime === 'application/xml' || mime === 'text/xml' || mime.endsWith('+xml');
}

export function responseCharset(response: Response): string {
    const contentType = response.headers.get('content-type') ?? '';
    return /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1]?.toLowerCase() ?? '';
}

function detectBom(bytes: Uint8Array): string {
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
    return '';
}

function xmlDeclarationEncoding(bytes: Uint8Array): string {
    const head = String.fromCharCode(...bytes.subarray(0, 200));
    return /^<\?xml\s[^>]*?encoding\s*=\s*["']([\w.:-]+)["']/.exec(head)?.[1] ?? '';
}

function detectUtf16WithoutBom(bytes: Uint8Array): string {
    if (bytes[0] === 0x3c && bytes[1] === 0x00) return 'utf-16le';
    if (bytes[0] === 0x00 && bytes[1] === 0x3c) return 'utf-16be';
    return '';
}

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

async function readXmlText(response: Response): Promise<string> {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return createDecoder(
        detectBom(bytes),
        detectUtf16WithoutBom(bytes),
        responseCharset(response),
        xmlDeclarationEncoding(bytes),
    ).decode(bytes);
}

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