import type { FencePostDefs } from '../core/fencePosts.ts';
import type { MeshData } from '../core/mesher.ts';
import type { LiquidSurfaces, Neighbourhood } from '../core/meshInput.ts';
import type { RampRead } from '../core/rampSurface.ts';
import type { SkySnapshot } from '../core/skySnapshot.ts';
import type { SkyResult } from '../core/skyTransport.ts';
import type { StrutShape } from '../core/strutShape.ts';
import type { WireMeshes } from '../core/wireMesh.ts';

/** The block tables a mesher keeps for every chunk it meshes. */
export interface MesherInit {
  type: 'init';
  colors: Uint8Array;
  patterns: Uint8Array;
  weatherable: Uint8Array;
  /** Soft-edge class per block id (`blendClasses`); without it every border between surfaces is hard. */
  blend?: Uint8Array;
  wireMeshes: WireMeshes;
  struts?: readonly (StrutShape | undefined)[];
  liquids: LiquidSurfaces;
  fencePosts: FencePostDefs;
  /** 1 per block id that darkens wide occlusion. */
  occluders: Uint8Array;
  /** Each block's solidity and ramp length by id; without them the mesher draws every rise as a step. */
  rampBlocks?: RampRead['blocks'];
}

/**
 * One neighbour of a requested chunk: its uniform id, blocks the mesher keeps for that chunk from
 * then on, or null for the blocks the mesher already keeps for it.
 */
export type SentChunk = number | Uint16Array | null;

/** A `Neighbourhood` as a request carries it to a mesher that keeps the blocks earlier requests sent. */
export interface SentNeighbourhood {
  /** Ordered by `neighbourIndex`. */
  readonly chunks: readonly SentChunk[];
  readonly onFloor: boolean;
  /** Sent whole with every request, unlike `chunks`: they are few, and a mark changes in the same edit as a block. */
  readonly playerWork: NonNullable<Neighbourhood['playerWork']>;
  /** Chunk keys whose blocks the mesher stops keeping, before it reads `chunks`. */
  readonly dropped: readonly string[];
}

/** One chunk to mesh, with its neighbours' blocks as they were when it was requested. */
export interface MeshRequest {
  type: 'mesh';
  key: string;
  version: number;
  neighbourhood: SentNeighbourhood;
  /** Draws eased slopes with the init's ramp table, so they can be turned on and off without a new init. */
  slopes?: true;
}

/** A mesh request as its mesher reads it, with every neighbour's blocks in hand. */
export interface ReceivedMeshRequest extends Omit<MeshRequest, 'neighbourhood'> {
  neighbourhood: Neighbourhood;
}

export type ToMesher = MesherInit | MeshRequest | { type: 'sky'; id: number; input: SkySnapshot };

export type FromMesher =
  | Meshed
  | { type: 'meshFailed'; key: string; message: string }
  | { type: 'sky'; id: number; result: SkyResult; workerRealMs: number };

interface Meshed {
  type: 'mesh';
  key: string;
  version: number;
  mesh: MeshData;
  /** Time spent in buildMesh, in milliseconds. */
  ms: number;
}

/** What a mesher reports back: a reply, or a failure that leaves its replies unusable. */
export interface MesherHandlers {
  message: (reply: FromMesher) => void;
  failure: (reason: string) => void;
}

/** One mesher, named without DOM types so the streamer needs no browser to schedule meshing. */
export interface MesherPort {
  post: (msg: ToMesher, transfer: readonly ArrayBuffer[]) => void;
  listen: (handlers: MesherHandlers) => void;
}

/** The meshers a streamer schedules across; the caller owns how many and how they run. */
export interface MesherSource {
  readonly count: number;
  create: () => MesherPort;
}
