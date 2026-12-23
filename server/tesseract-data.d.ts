declare module '@tesseract.js-data/eng' {
  interface TesseractLangData {
    code: string;
    gzip: boolean;
    langPath: string;
  }
  const data: TesseractLangData;
  export default data;
}
