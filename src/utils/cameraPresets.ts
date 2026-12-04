import { AspectOrientation, CameraPresetId, EditorLayer } from '../types/editor';

export interface CameraPresetGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  borderRadius: number;
  borderWidth: number;
  borderColor: string;
  objectFit: 'cover' | 'contain';
}

export const CAMERA_PRESET_LABELS: Record<CameraPresetId, string> = {
  'top-split': 'Split Arriba',
  'bottom-split': 'Split Abajo',
  'top-right': 'Esquina Sup. Der.',
  'top-left': 'Esquina Sup. Izq.',
  'bottom-right': 'Esquina Inf. Der.',
  'bottom-left': 'Esquina Inf. Izq.',
  'circle-top-right': 'Círculo PiP',
  full: 'Pantalla Completa',
};

export function getCameraGeometry(
  preset: CameraPresetId,
  orientation: AspectOrientation
): CameraPresetGeometry {
  if (orientation === 'vertical') {
    switch (preset) {
      case 'top-split':
        return {
          x: 50,
          y: 19,
          width: 100,
          height: 38,
          borderRadius: 0,
          borderWidth: 0,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
      case 'bottom-split':
        return {
          x: 50,
          y: 75,
          width: 100,
          height: 50,
          borderRadius: 0,
          borderWidth: 0,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
      case 'top-right':
        return {
          x: 76,
          y: 17,
          width: 40,
          height: 22,
          borderRadius: 6,
          borderWidth: 4,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
      case 'top-left':
        return {
          x: 24,
          y: 17,
          width: 40,
          height: 22,
          borderRadius: 6,
          borderWidth: 4,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
      case 'bottom-right':
        return {
          x: 76,
          y: 80,
          width: 40,
          height: 22,
          borderRadius: 6,
          borderWidth: 4,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
      case 'bottom-left':
        return {
          x: 24,
          y: 80,
          width: 40,
          height: 22,
          borderRadius: 6,
          borderWidth: 4,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
      case 'circle-top-right':
        return {
          x: 78,
          y: 16,
          width: 34,
          height: 19.125,
          borderRadius: 50,
          borderWidth: 5,
          borderColor: '#F43F5E',
          objectFit: 'cover',
        };
      case 'full':
        return {
          x: 50,
          y: 50,
          width: 100,
          height: 100,
          borderRadius: 0,
          borderWidth: 0,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
    }
  } else {
    // Horizontal 16:9
    switch (preset) {
      case 'top-split':
        return {
          x: 19,
          y: 50,
          width: 38,
          height: 100,
          borderRadius: 0,
          borderWidth: 0,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
      case 'bottom-split':
        return {
          x: 75,
          y: 50,
          width: 50,
          height: 100,
          borderRadius: 0,
          borderWidth: 0,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
      case 'top-right':
        return {
          x: 84,
          y: 19,
          width: 26,
          height: 28,
          borderRadius: 6,
          borderWidth: 4,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
      case 'top-left':
        return {
          x: 16,
          y: 19,
          width: 26,
          height: 28,
          borderRadius: 6,
          borderWidth: 4,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
      case 'bottom-right':
        return {
          x: 84,
          y: 81,
          width: 26,
          height: 28,
          borderRadius: 6,
          borderWidth: 4,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
      case 'bottom-left':
        return {
          x: 16,
          y: 81,
          width: 26,
          height: 28,
          borderRadius: 6,
          borderWidth: 4,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
      case 'circle-top-right':
        return {
          x: 86,
          y: 20,
          width: 18,
          height: 32,
          borderRadius: 50,
          borderWidth: 5,
          borderColor: '#F43F5E',
          objectFit: 'cover',
        };
      case 'full':
        return {
          x: 50,
          y: 50,
          width: 100,
          height: 100,
          borderRadius: 0,
          borderWidth: 0,
          borderColor: '#FFFFFF',
          objectFit: 'cover',
        };
    }
  }
}

export function getGameGeometryForCameraPreset(
  cameraPreset: CameraPresetId | undefined,
  orientation: AspectOrientation
): Pick<EditorLayer, 'x' | 'y' | 'width' | 'height' | 'objectFit'> {
  if (cameraPreset === 'top-split') {
    if (orientation === 'vertical') {
      return { x: 50, y: 69, width: 100, height: 62, objectFit: 'cover' };
    }
    return { x: 69, y: 50, width: 62, height: 100, objectFit: 'cover' };
  }
  return { x: 50, y: 50, width: 100, height: 100, objectFit: 'cover' };
}

/**
 * Ensures text/subtitle layers stay at the top when keepTextOnTop is enabled,
 * while preserving the user's relative order within text/non-text groups.
 */
export function enforceLayerRules(
  layers: EditorLayer[],
  keepTextOnTop: boolean
): EditorLayer[] {
  if (!keepTextOnTop) return layers;
  const textLayers = layers.filter((l) => l.kind === 'text' || l.kind === 'subtitle');
  const mediaLayers = layers.filter((l) => l.kind !== 'text' && l.kind !== 'subtitle');
  return [...textLayers, ...mediaLayers];
}
