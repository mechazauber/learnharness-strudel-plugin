declare module "@strudel/web" {
  export function initStrudel(options?: {
    audioContext?: AudioContext;
    prebake?: () => Promise<unknown>;
    [key: string]: unknown;
  }): Promise<unknown>;
  export function evaluate(code: string, autoplay?: boolean): Promise<unknown>;
  export function hush(): void;
  export function initAudio(options?: {
    disableWorklets?: boolean;
    maxPolyphony?: number;
    audioDeviceName?: string;
    multiChannelOrbits?: boolean;
  }): Promise<unknown>;
  export function setAudioContext(context: AudioContext): AudioContext;
  export function loadWorklets(): Promise<unknown>;
  export function initAudioOnFirstClick(): Promise<unknown>;
}
