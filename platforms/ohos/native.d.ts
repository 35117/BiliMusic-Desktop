export const tauriOhosPluginInitialize: (callback: (request: string) => void, files: string, cache: string, temp: string) => void;
export const tauriOhosPluginResponse: (id: number, success: boolean, payload: string) => void;
export const tauriOhosPluginClose: () => void;
export const bilimusicOhosState: (payload: string) => void;
export const bilimusicOhosResumeCheckpoint: (payload: string) => string;
export const bilimusicOhosListening: (payload: string) => void;

export const bilimusicOhosResolve: (request: number, payload: string) => void;
export const bilimusicOhosDiagnostic: (payload: string) => void;
export const bilimusicOhosCancelResolve: () => void;
