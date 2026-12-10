import { GateError } from './model.ts';
import { nextChunk, sha256Hex, Transfer, type Command, type EventBody } from './protocol.ts';

type Offer = Extract<EventBody, { kind: 'raster-offer' }>;
export type RasterSource = Pick<Offer, 'width' | 'height' | 'mime'> & { bytes: Uint8Array };
export type NormalizeRaster = (source: RasterSource, maximum: number) => Promise<Uint8Array>;
type RasterCommand = Extract<Command, { kind: 'raster-pull' | 'raster-result' | 'raster-chunk' | 'raster-failed' }>;

export class RasterTransfer {
  private sent = 0;
  private input?: Transfer;
  private resolve!: (bytes: Uint8Array) => void;
  private reject!: (error: GateError) => void;
  readonly result = new Promise<Uint8Array>((resolve, reject) => {
    this.resolve = resolve;
    this.reject = reject;
  });

  constructor(private readonly source: RasterSource, private readonly maximum: number,
    private readonly emit: (body: EventBody) => void) {}

  offer() {
    const { bytes, width, height, mime } = this.source;
    this.emit({ kind: 'raster-offer', size: bytes.length, sha: sha256Hex(bytes),
      width, height, mime, maximum: this.maximum });
  }

  accept(message: RasterCommand) {
    if (message.kind === 'raster-pull' && !this.input &&
        message.offset === this.sent && this.sent < this.source.bytes.length) {
      const bytes = nextChunk(this.source.bytes, this.sent);
      this.sent += bytes.length;
      this.emit({ kind: 'raster-data', offset: message.offset, bytes });
    } else if (this.sent === this.source.bytes.length) {
      if (message.kind === 'raster-failed' && !this.input) {
        this.abort(message.code);
        return;
      }
      if (message.kind === 'raster-result' && !this.input && message.size <= this.maximum) {
        this.input = new Transfer(message.size, message.sha);
        this.emit({ kind: 'raster-ack', offset: 0 });
        return;
      }
      if (message.kind === 'raster-chunk' && this.input) {
        this.input.append(message.offset, message.bytes);
        if (this.input.offset === this.input.bytes.length) this.resolve(this.input.finish());
        else this.emit({ kind: 'raster-ack', offset: this.input.offset });
        return;
      }
      throw new GateError('transport.sequence');
    } else throw new GateError('transport.sequence');
  }

  abort(code: string) { this.reject(new GateError(code)); }
}
