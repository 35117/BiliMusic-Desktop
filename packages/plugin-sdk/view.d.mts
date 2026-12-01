import type {Appearance, ArtworkRef, CallOptions, Cleanup, Json, SdkValue} from './sdk.mjs'

export type ViewContext<T = Json> = {initialState: T; appearance: Appearance; presentation?: 'page' | 'panel' | 'dialog'}
export type ArtworkSize = 'thumbnail' | 'preview'
export interface ArtworkResolution {url: string; width: number; height: number; cost?: number}
export interface ViewClient {
  getContext<T = Json>(options?: CallOptions): Promise<ViewContext<T>>
  request<T extends SdkValue = SdkValue>(action: string, payload?: SdkValue, options?: CallOptions): Promise<T>
  resolveArtwork(ref: ArtworkRef, options?: CallOptions): Promise<string | null>
  resolveArtwork(ref: ArtworkRef, options: CallOptions & {metadata: true; size?: ArtworkSize}): Promise<ArtworkResolution | null>
  releaseArtwork(url: string): Promise<void>
  on<T extends SdkValue = SdkValue>(event: string, handler: (payload: T) => void | Promise<void>): Cleanup
}
export interface ViewTransport {
  request(method: 'context' | 'request' | 'artwork' | 'artworkInfo' | 'artworkRelease', args: Json[], options?: CallOptions): Promise<Json> | Json
  subscribe(listener: (message: {event: string; payload: Json}) => void): Cleanup | void
}
export function createViewClient(transport: ViewTransport): ViewClient
export const view: ViewClient
export function createArtworkObserver(options?: {root?: Element | Document | null; rootMargin?: string; client?: ViewClient}): {
  observe(target: Element, references: (signal: AbortSignal) => Promise<ArtworkRef | readonly ArtworkRef[] | null>, options?: {size?: ArtworkSize}): void
  unobserve(target: Element): void
  disconnect(): void
}
