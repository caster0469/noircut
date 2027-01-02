/**
 * Minimal schema types for `.noircut.json` project files.
 */

export type TrackKind = 'video' | 'text' | 'audio' | 'bgm' | 'scene3d';

export type ClipKind = TrackKind;

export type MediaKind = 'video' | 'image' | 'audio';

export interface MediaAsset {
  id: string;
  path: string;
  name: string;
  kind: MediaKind;
  durationMs: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  codec: string | null;
  hasAudio: boolean;
  fileSize: number | null;
}

export type Scene3DObjectType = 'mesh' | 'text3d' | 'light' | 'camera';

export interface Transform {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  opacity: number;
}

export interface TranscriptToken {
  id: string;
  text: string;
  startMs: number;
  endMs: number;
  confidence?: number;
  speaker?: string;
}

export interface Scene3DObject {
  id: string;
  name: string;
  type: Scene3DObjectType;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  visible: boolean;
  assetPath?: string;
  properties?: Record<string, unknown>;
}

export interface TextStyle {
  fontSize: number;
  color: string;
  outlineEnabled: boolean;
  outlineColor: string;
  outlineWidth: number;
  shadowEnabled: boolean;
  backgroundEnabled: boolean;
  backgroundColor: string;
}

export interface Clip {
  id: string;
  trackId: string;
  kind: ClipKind;
  name: string;
  startMs: number;
  durationMs: number;
  sourcePath?: string;
  sourceInMs?: number;
  sourceDurationMs?: number;
  transform?: Transform;
  playbackRate?: number;
  textContent?: string;
  textStyle?: TextStyle;
  transcriptTokens?: TranscriptToken[];
  scene3dObjects?: Scene3DObject[];
  muted?: boolean;
  volume?: number;
  pan?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
}

export interface Track {
  id: string;
  name: string;
  kind: TrackKind;
  order: number;
  muted: boolean;
  locked: boolean;
  hidden: boolean;
  clips: Clip[];
}

export interface Project {
  version: string;
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  sampleRate: number;
  durationMs: number;
  tracks: Track[];
  createdAt: string;
  updatedAt: string;
}
