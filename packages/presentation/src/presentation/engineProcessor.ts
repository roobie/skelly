import { ENGINE_PROCESSOR, type EngineMessage } from './engineMessages.ts';
import { createEngineModel, type EngineModel } from './engineModel.ts';

// The audio worklet's global scope has these; the page's types do not.
declare const sampleRate: number;
interface WorkletProcessor {
  readonly port: MessagePort;
}
declare const AudioWorkletProcessor: new () => WorkletProcessor;
declare function registerProcessor(name: string, processor: new () => WorkletProcessor): void;

class EngineProcessor extends AudioWorkletProcessor {
  private model: EngineModel | undefined;
  private stopped = false;

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<EngineMessage>) => {
      if (data.type === 'configure') {
        this.model = createEngineModel(data.voice, sampleRate);
      } else if (data.type === 'aim') {
        this.model?.aim(data.targets, data.first);
      } else {
        this.stopped = true;
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]?.[0];
    if (out) {
      this.model?.render(out);
    }
    return !this.stopped;
  }
}

registerProcessor(ENGINE_PROCESSOR, EngineProcessor);
