import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useZxing, type BarcodeFormat } from 'react-zxing';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { App } from '@capacitor/app';
import { X, Camera, Zap, ZapOff, SwitchCamera, Volume2, RotateCcw, Keyboard } from 'lucide-react';
import { useBackDismiss } from '../lib/backNavigation';
import { normalizeCode } from '../lib/barcode';

interface BarcodeScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onScan: (barcode: string) => void;
}

type CameraStatus =
  | 'idle'
  | 'starting'
  | 'ready'
  | 'denied'
  | 'unavailable'
  | 'busy'
  | 'engine-failed';

interface ClassifiedCameraError {
  status: Exclude<CameraStatus, 'idle' | 'starting' | 'ready'>;
  title: string;
  message: string;
  canRetry: boolean;
  clearDeviceId?: boolean;
}

interface TorchActions {
  on: () => Promise<void>;
  off: () => Promise<void>;
}

const PRESENCE_GAP_MS = 1000;

const SCAN_FORMATS: BarcodeFormat[] = [
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'code_128',
  'code_39',
  'code_93',
  'itf',
  'codabar',
  'qr_code',
];

function isErrorStatus(status: CameraStatus): boolean {
  return (
    status === 'denied' ||
    status === 'unavailable' ||
    status === 'busy' ||
    status === 'engine-failed'
  );
}

function isRearLabel(label: string): boolean {
  return /back|rear|environment/i.test(label);
}

function classifyCameraError(error: unknown, hasSelectedDevice: boolean): ClassifiedCameraError {
  const name =
    typeof error === 'object' && error !== null && 'name' in error
      ? String((error as { name?: unknown }).name ?? '')
      : '';
  const msg = error instanceof Error ? error.message : String(error ?? '');
  const secureContextBlocked =
    (typeof window !== 'undefined' && !window.isSecureContext) ||
    /secure context/i.test(msg);

  if (secureContextBlocked) {
    return {
      status: 'unavailable',
      title: 'Camera Requires HTTPS',
      message: 'Camera access requires HTTPS or localhost. Use a secure link or enter the barcode manually below.',
      canRetry: false,
    };
  }

  if (
    typeof navigator !== 'undefined' &&
    (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function')
  ) {
    return {
      status: 'unavailable',
      title: 'Camera Not Supported',
      message: 'This browser does not support camera access. Enter the barcode manually below.',
      canRetry: false,
    };
  }

  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return {
      status: 'denied',
      title: 'Camera Permission Denied',
      message: 'Allow camera access in your browser or device settings, then reopen the scanner.',
      canRetry: false,
    };
  }

  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      status: 'unavailable',
      title: 'No Camera Found',
      message: 'No camera was detected on this device. Enter the barcode manually below.',
      canRetry: false,
    };
  }

  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      status: 'busy',
      title: 'Camera Is Busy',
      message: 'Close any other app using the camera and tap Retry.',
      canRetry: true,
    };
  }

  if (name === 'OverconstrainedError') {
    return {
      status: 'unavailable',
      title: 'Camera Unavailable',
      message: 'The selected camera could not be opened. Tap Retry to use the default camera.',
      canRetry: true,
      clearDeviceId: hasSelectedDevice,
    };
  }

  if (/wasm|webassembly|failed to fetch|network|compile|instantiate|load/i.test(msg) || error instanceof TypeError) {
    return {
      status: 'engine-failed',
      title: 'Scanner Engine Failed',
      message: 'The barcode scanner engine failed to load. Check your connection and tap Retry.',
      canRetry: true,
    };
  }

  if (/permission|notallowed|denied/i.test(msg)) {
    return {
      status: 'denied',
      title: 'Camera Permission Denied',
      message: 'Allow camera access in your browser or device settings, then reopen the scanner.',
      canRetry: false,
    };
  }

  if (/notfound|devicesnotfound/i.test(msg)) {
    return {
      status: 'unavailable',
      title: 'No Camera Found',
      message: 'No camera was detected on this device. Enter the barcode manually below.',
      canRetry: false,
    };
  }

  if (/notreadable|trackstart|in use|busy/i.test(msg)) {
    return {
      status: 'busy',
      title: 'Camera Is Busy',
      message: 'Close any other app using the camera and tap Retry.',
      canRetry: true,
    };
  }

  if (/overconstrained/i.test(msg)) {
    return {
      status: 'unavailable',
      title: 'Camera Unavailable',
      message: 'The selected camera could not be opened. Tap Retry to use the default camera.',
      canRetry: true,
      clearDeviceId: hasSelectedDevice,
    };
  }

  if (/not supported/i.test(msg)) {
    return {
      status: 'unavailable',
      title: 'Camera Not Supported',
      message: 'This browser does not support camera access. Enter the barcode manually below.',
      canRetry: false,
    };
  }

  return {
    status: 'engine-failed',
    title: 'Unable to Start Camera',
    message: 'Could not start the camera stream. Tap Retry or enter the barcode manually below.',
    canRetry: true,
  };
}

interface ScannerCameraProps {
  activeDeviceId: string | null;
  onAcceptScan: (code: string) => void;
  onReady: (devices: MediaDeviceInfo[], activeId: string | null, facingMode: string | null) => void;
  onError: (error: unknown) => void;
  onTorchStateChange: (isAvailable: boolean, isOn: boolean) => void;
  torchActionsRef: React.MutableRefObject<TorchActions | null>;
}

function ScannerCamera({
  activeDeviceId,
  onAcceptScan,
  onReady,
  onError,
  onTorchStateChange,
  torchActionsRef,
}: ScannerCameraProps) {
  const seenRef = useRef(new Map<string, number>());

  const constraints = useMemo<MediaStreamConstraints>(() => ({
    audio: false,
    video: activeDeviceId
      ? {
          deviceId: { ideal: activeDeviceId },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        }
      : {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
  }), [activeDeviceId]);

  const handleDecode = useCallback((result: { rawValue: string }) => {
    const trimmed = String(result.rawValue ?? '').trim();
    const key = normalizeCode(trimmed);
    if (!key) return;
    const now = Date.now();
    for (const [seen, at] of seenRef.current) {
      if (now - at >= PRESENCE_GAP_MS) {
        seenRef.current.delete(seen);
      }
    }
    if (seenRef.current.has(key)) {
      seenRef.current.set(key, now);
      return;
    }
    seenRef.current.set(key, now);
    onAcceptScan(trimmed);
  }, [onAcceptScan]);

  const { ref, torch } = useZxing({
    wasmUrl,
    constraints,
    formats: SCAN_FORMATS,
    timeBetweenDecodingAttempts: 300,
    onDecodeResult: handleDecode,
    onError,
  });

  useEffect(() => {
    torchActionsRef.current = { on: torch.on, off: torch.off };
    onTorchStateChange(Boolean(torch.isAvailable), torch.isOn);
    return () => {
      torchActionsRef.current = null;
    };
  }, [torch.isAvailable, torch.isOn, torch.on, torch.off, onTorchStateChange, torchActionsRef]);

  const handlePlaying = useCallback(() => {
    const video = ref.current;
    const stream = video?.srcObject as MediaStream | null;
    const track = stream?.getVideoTracks?.()[0];
    const settings = track?.getSettings?.();
    const activeId = typeof settings?.deviceId === 'string' ? settings.deviceId : null;
    const facingMode = typeof settings?.facingMode === 'string' ? settings.facingMode : null;

    if (!navigator.mediaDevices?.enumerateDevices) {
      onReady([], activeId, facingMode);
      return;
    }

    navigator.mediaDevices
      .enumerateDevices()
      .then(allDevices => {
        const videoDevices = allDevices.filter(d => d.kind === 'videoinput');
        onReady(videoDevices, activeId, facingMode);
      })
      .catch(() => {
        onReady([], activeId, facingMode);
      });
  }, [ref, onReady]);

  return (
    <video
      ref={ref}
      onPlaying={handlePlaying}
      className="w-full h-full object-cover"
      playsInline
      muted
    />
  );
}

export default function BarcodeScannerModal({ isOpen, onClose, onScan }: BarcodeScannerModalProps) {
  const [lastScanned, setLastScanned] = useState<string | null>(null);
  const [scanCount, setScanCount] = useState(0);
  const [manualCode, setManualCode] = useState('');
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>('idle');
  const [cameraError, setCameraError] = useState<ClassifiedCameraError | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [cameraKey, setCameraKey] = useState(0);
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const torchActionsRef = useRef<TorchActions | null>(null);
  const activeTrackDeviceIdRef = useRef<string | null>(null);
  const autoSwitchedRef = useRef(false);
  const overconstrainedRetriedRef = useRef(false);
  const cameraStatusRef = useRef<CameraStatus>('idle');

  useEffect(() => {
    cameraStatusRef.current = cameraStatus;
  }, [cameraStatus]);

  useBackDismiss(isOpen, onClose);

  const remountCamera = useCallback((nextDeviceId?: string | null) => {
    if (nextDeviceId !== undefined) {
      setSelectedDeviceId(nextDeviceId);
    }
    setCameraError(null);
    setCameraStatus('starting');
    setTorchAvailable(false);
    setTorchOn(false);
    setCameraKey(prev => prev + 1);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setLastScanned(null);
      setScanCount(0);
      setManualCode('');
      setCameraStatus('idle');
      setCameraError(null);
      setDevices([]);
      setSelectedDeviceId(null);
      setTorchAvailable(false);
      setTorchOn(false);
      activeTrackDeviceIdRef.current = null;
      autoSwitchedRef.current = false;
      overconstrainedRetriedRef.current = false;
      return;
    }

    autoSwitchedRef.current = false;
    overconstrainedRetriedRef.current = false;
    setCameraError(null);
    setCameraStatus('starting');
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const handleResume = () => {
      if (cameraStatusRef.current === 'denied') return;
      remountCamera();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        handleResume();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    let appHandle: PluginListenerHandle | null = null;
    let disposed = false;
    if (Capacitor.isNativePlatform()) {
      App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          handleResume();
        }
      }).then(handle => {
        if (disposed) {
          handle.remove();
        } else {
          appHandle = handle;
        }
      }).catch(() => {});
    }

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (appHandle) {
        appHandle.remove();
      }
    };
  }, [isOpen, remountCamera]);

  const handleAcceptScan = useCallback((code: string) => {
    setLastScanned(code);
    setScanCount(prev => prev + 1);
    try {
      if ('vibrate' in navigator) {
        navigator.vibrate(100);
      }
    } catch {}
    onScan(code);
  }, [onScan]);

  const handleCameraReady = useCallback((videoDevices: MediaDeviceInfo[], activeId: string | null, facingMode: string | null) => {
    activeTrackDeviceIdRef.current = activeId;
    setDevices(videoDevices);
    overconstrainedRetriedRef.current = false;

    if (!autoSwitchedRef.current && !selectedDeviceId && facingMode === 'user') {
      const rearDevice = videoDevices.find(d => d.deviceId && isRearLabel(d.label));
      if (rearDevice) {
        autoSwitchedRef.current = true;
        remountCamera(rearDevice.deviceId);
        return;
      }
    }

    setCameraError(null);
    setCameraStatus('ready');
  }, [selectedDeviceId, remountCamera]);

  const handleCameraError = useCallback((error: unknown) => {
    const classified = classifyCameraError(error, Boolean(selectedDeviceId));
    if (classified.clearDeviceId && !overconstrainedRetriedRef.current) {
      overconstrainedRetriedRef.current = true;
      remountCamera(null);
      return;
    }
    setTorchAvailable(false);
    setTorchOn(false);
    setCameraError(classified);
    setCameraStatus(classified.status);
  }, [selectedDeviceId, remountCamera]);

  const handleTorchStateChange = useCallback((isAvailable: boolean, isOn: boolean) => {
    setTorchAvailable(isAvailable);
    setTorchOn(isOn);
  }, []);

  const handleToggleTorch = () => {
    const actions = torchActionsRef.current;
    if (!actions || !torchAvailable) return;
    if (torchOn) {
      actions.off().catch(() => {});
    } else {
      actions.on().catch(() => {});
    }
  };

  const handleSwitchCamera = () => {
    if (devices.length < 2) return;
    const currentId = selectedDeviceId ?? activeTrackDeviceIdRef.current;
    const currentIdx = currentId ? devices.findIndex(d => d.deviceId === currentId) : -1;
    const nextIdx = (currentIdx + 1) % devices.length;
    const nextDevice = devices[nextIdx];
    if (!nextDevice?.deviceId) return;
    autoSwitchedRef.current = true;
    remountCamera(nextDevice.deviceId);
  };

  const handleRetry = () => {
    const nextDeviceId = cameraError?.clearDeviceId ? null : selectedDeviceId;
    remountCamera(nextDeviceId);
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = manualCode.trim();
    if (!trimmed) return;
    handleAcceptScan(trimmed);
    setManualCode('');
  };

  if (!isOpen) return null;

  const showError = isErrorStatus(cameraStatus) && cameraError !== null;

  return (
    <div className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full sm:max-w-md bg-white sm:rounded-3xl rounded-t-3xl overflow-hidden flex flex-col max-h-[90vh] sm:max-h-[85vh] shadow-2xl animate-slide-up">
        <div className="pt-3 pb-1 sm:hidden">
          <div className="pull-indicator" />
        </div>

        <div className="px-4 py-3 flex items-center justify-between border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-black flex items-center justify-center">
              <Camera className="w-4 h-4 text-white" />
            </div>
            <div>
              <h4 className="font-bold text-sm text-slate-900">Scan Barcode</h4>
              <p className="text-[10px] text-slate-400 font-medium">Point camera at barcode</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {devices.length > 1 && !showError && (
              <button
                type="button"
                onClick={handleSwitchCamera}
                className="p-2 text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-xl cursor-pointer transition-colors"
                title="Switch camera"
              >
                <SwitchCamera className="w-4.5 h-4.5" />
              </button>
            )}
            {torchAvailable && !showError && (
              <button
                type="button"
                onClick={handleToggleTorch}
                className={`p-2 rounded-xl cursor-pointer transition-colors ${torchOn ? 'bg-black text-white' : 'text-slate-500 hover:text-slate-700 hover:bg-slate-100'}`}
                title={torchOn ? 'Turn off flashlight' : 'Turn on flashlight'}
              >
                {torchOn ? <Zap className="w-4.5 h-4.5" /> : <ZapOff className="w-4.5 h-4.5" />}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-xl cursor-pointer transition-colors"
              aria-label="Close scanner"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="relative bg-black flex-1 min-h-[280px] max-h-[380px] overflow-hidden">
          {showError ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
              <div className="w-16 h-16 rounded-2xl bg-white/10 flex items-center justify-center mb-4">
                <Camera className="w-8 h-8 text-white/50" />
              </div>
              <p className="text-white/90 text-sm font-semibold mb-1">{cameraError.title}</p>
              <p className="text-white/60 text-xs leading-relaxed">{cameraError.message}</p>
              <div className="mt-4 flex items-center gap-2">
                {cameraError.canRetry && (
                  <button
                    type="button"
                    onClick={handleRetry}
                    className="px-5 py-2.5 bg-white text-black rounded-xl text-xs font-bold cursor-pointer hover:bg-white/90 transition-colors flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Retry</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className={`px-5 py-2.5 rounded-xl text-xs font-bold cursor-pointer transition-colors ${cameraError.canRetry ? 'bg-white/15 text-white hover:bg-white/25' : 'bg-white text-black hover:bg-white/90'}`}
                >
                  Close
                </button>
              </div>
            </div>
          ) : (
            <>
              <div key={cameraKey} className="w-full h-full">
                <ScannerCamera
                  activeDeviceId={selectedDeviceId}
                  onAcceptScan={handleAcceptScan}
                  onReady={handleCameraReady}
                  onError={handleCameraError}
                  onTorchStateChange={handleTorchStateChange}
                  torchActionsRef={torchActionsRef}
                />
              </div>

              {cameraStatus !== 'ready' && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60">
                  <div className="w-10 h-10 border-3 border-white/30 border-t-white rounded-full animate-spin mb-3" />
                  <p className="text-white/70 text-xs font-medium">Starting camera...</p>
                </div>
              )}

              <div className="absolute inset-0 pointer-events-none">
                <div className="absolute inset-0 bg-black/40" style={{
                  maskImage: 'radial-gradient(ellipse 60% 45% at center, transparent 0%, black 100%)',
                  WebkitMaskImage: 'radial-gradient(ellipse 60% 45% at center, transparent 0%, black 100%)',
                }} />

                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[70%] aspect-[3/2]">
                  <div className="absolute top-0 left-0 w-6 h-6 border-t-3 border-l-3 border-white rounded-tl-lg" />
                  <div className="absolute top-0 right-0 w-6 h-6 border-t-3 border-r-3 border-white rounded-tr-lg" />
                  <div className="absolute bottom-0 left-0 w-6 h-6 border-b-3 border-l-3 border-white rounded-bl-lg" />
                  <div className="absolute bottom-0 right-0 w-6 h-6 border-b-3 border-r-3 border-white rounded-br-lg" />

                  <div className="absolute top-1/2 left-[10%] right-[10%] h-0.5 -translate-y-1/2">
                    <div className="w-full h-full bg-gradient-to-r from-transparent via-white to-transparent opacity-70 animate-pulse" />
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="px-4 py-3.5 bg-white safe-area-bottom space-y-2.5">
          {lastScanned ? (
            <div className="flex items-center gap-3 p-3 bg-slate-50 rounded-2xl border border-slate-100">
              <div className="w-8 h-8 rounded-xl bg-black flex items-center justify-center shrink-0">
                <Volume2 className="w-4 h-4 text-white" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">Last Scanned</p>
                <p className="text-sm font-mono font-bold text-slate-900 truncate">{lastScanned}</p>
              </div>
              <span className="shrink-0 text-[10px] font-bold bg-black text-white px-2 py-0.5 rounded-full">{scanCount}</span>
            </div>
          ) : (
            <div className="flex items-center justify-center gap-2 py-1.5 text-slate-400">
              <div className="w-2 h-2 rounded-full bg-slate-300 animate-pulse" />
              <p className="text-xs font-medium">Waiting for barcode...</p>
            </div>
          )}

          <form onSubmit={handleManualSubmit} className="flex items-center gap-2">
            <div className="relative flex-1">
              <Keyboard className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="Enter barcode manually..."
                aria-label="Enter barcode manually"
                className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-medium text-slate-900 focus:outline-none focus:border-black focus:bg-white transition-all"
              />
            </div>
            <button
              type="submit"
              disabled={!manualCode.trim()}
              className="px-4 py-2 bg-black hover:bg-gray-800 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold rounded-xl cursor-pointer transition-colors shrink-0"
            >
              Add
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
