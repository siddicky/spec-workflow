/**
 * Builds a converter from a source string's UTF-8 byte offsets to UTF-16 code-unit offsets. Byte
 * offsets inside a multi-byte character map to the start of that character; offsets outside the
 * string are clamped.
 */
export declare const createSourceIndex: (text: string) => ((byteOffset: number) => number);
