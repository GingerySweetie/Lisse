/** Browser build of tesseract.js. The package entry is CJS and can pull the Node worker. */
declare module 'tesseract.js/dist/tesseract.esm.min.js' {
  interface TesseractOcrWorker {
    setParameters(params: Record<string, string>): Promise<unknown>;
    recognize(
      image: Blob | HTMLCanvasElement,
      options?: { rotateAuto?: boolean },
    ): Promise<{ data: { text: string; confidence: number } }>;
    terminate(): Promise<unknown>;
  }

  interface TesseractBrowser {
    createWorker(
      langs?: string | string[],
      oem?: number,
      options?: {
        logger?: (message: { status: string; progress: number }) => void;
        errorHandler?: (err: unknown) => void;
        workerPath?: string;
        gzip?: boolean;
      },
    ): Promise<TesseractOcrWorker>;
    OEM: { LSTM_ONLY: number };
    PSM: { AUTO: string; SINGLE_BLOCK: string };
  }

  const tesseract: TesseractBrowser;
  export default tesseract;
}
