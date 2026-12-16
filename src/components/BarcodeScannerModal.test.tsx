import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import React from 'react';
import type { UseZxingOptions } from 'react-zxing';

type MockUseZxingOptions = UseZxingOptions & {
  constraints?: MediaStreamConstraints;
  deviceId?: string;
};

const mockState: {
  options: MockUseZxingOptions | null;
  mountCount: number;
} = {
  options: null,
  mountCount: 0,
};

vi.mock('zxing-wasm/reader/zxing_reader.wasm?url', () => ({
  default: '/assets/zxing_reader.wasm',
}));

vi.mock('../lib/backNavigation', () => ({
  useBackDismiss: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => false,
  },
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(),
  },
}));

vi.mock('react-zxing', () => ({
  useZxing: (opts: MockUseZxingOptions) => {
    mockState.options = opts;
    React.useEffect(() => {
      mockState.mountCount += 1;
    }, []);
    const ref = React.useRef<HTMLVideoElement | null>(null);
    return {
      ref,
      torch: {
        isOn: false,
        isAvailable: false,
        on: vi.fn().mockResolvedValue(undefined),
        off: vi.fn().mockResolvedValue(undefined),
      },
    };
  },
}));

import BarcodeScannerModal from './BarcodeScannerModal';

function triggerDecode(rawValue: string) {
  act(() => {
    mockState.options?.onDecodeResult?.({
      rawValue,
      format: 'ean_13',
      boundingBox: {} as DOMRectReadOnly,
      cornerPoints: [
        { x: 0, y: 0 },
        { x: 0, y: 0 },
        { x: 0, y: 0 },
        { x: 0, y: 0 },
      ],
    });
  });
}

function triggerError(error: unknown) {
  act(() => {
    mockState.options?.onError?.(error);
  });
}

describe('BarcodeScannerModal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T00:00:00Z'));
    mockState.options = null;
    mockState.mountCount = 0;
    Object.defineProperty(window, 'isSecureContext', {
      value: true,
      configurable: true,
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: vi.fn(),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
      configurable: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('passes local wasmUrl and ideal environment constraints without deviceId option', () => {
    render(<BarcodeScannerModal isOpen={true} onClose={vi.fn()} onScan={vi.fn()} />);

    expect(mockState.options?.wasmUrl).toBe('/assets/zxing_reader.wasm');
    expect(mockState.options?.deviceId).toBeUndefined();
    expect(mockState.options?.constraints).toEqual({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
  });

  it('fires once when the same barcode is held continuously for 5 seconds', () => {
    const onScan = vi.fn();
    render(<BarcodeScannerModal isOpen={true} onClose={vi.fn()} onScan={onScan} />);

    for (let elapsed = 0; elapsed <= 5100; elapsed += 300) {
      triggerDecode('888001');
      act(() => {
        vi.advanceTimersByTime(300);
      });
    }

    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onScan).toHaveBeenCalledWith('888001');
  });

  it('re-arms after the barcode is absent for at least 1000ms', () => {
    const onScan = vi.fn();
    render(<BarcodeScannerModal isOpen={true} onClose={vi.fn()} onScan={onScan} />);

    triggerDecode('888001');
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    triggerDecode('888001');

    expect(onScan).toHaveBeenCalledTimes(2);
    expect(onScan).toHaveBeenNthCalledWith(1, '888001');
    expect(onScan).toHaveBeenNthCalledWith(2, '888001');
  });

  it('suppresses alternating A and B barcodes in frame after firing once each', () => {
    const onScan = vi.fn();
    render(<BarcodeScannerModal isOpen={true} onClose={vi.fn()} onScan={onScan} />);

    triggerDecode('CODE-A');
    act(() => {
      vi.advanceTimersByTime(300);
    });
    triggerDecode('CODE-B');
    act(() => {
      vi.advanceTimersByTime(300);
    });
    triggerDecode('CODE-A');
    act(() => {
      vi.advanceTimersByTime(300);
    });
    triggerDecode('CODE-B');

    expect(onScan).toHaveBeenCalledTimes(2);
    expect(onScan).toHaveBeenNthCalledWith(1, 'CODE-A');
    expect(onScan).toHaveBeenNthCalledWith(2, 'CODE-B');
  });

  it('dedupes whitespace and case variants while emitting trimmed raw value', () => {
    const onScan = vi.fn();
    render(<BarcodeScannerModal isOpen={true} onClose={vi.fn()} onScan={onScan} />);

    triggerDecode('abc123');
    act(() => {
      vi.advanceTimersByTime(300);
    });
    triggerDecode('  ABC123\r ');

    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onScan).toHaveBeenCalledWith('abc123');
  });

  it('renders Retry on NotReadableError and remounts ScannerCamera on click', () => {
    render(<BarcodeScannerModal isOpen={true} onClose={vi.fn()} onScan={vi.fn()} />);
    expect(mockState.mountCount).toBe(1);

    const busyError = Object.assign(new Error('Could not start video source'), { name: 'NotReadableError' });
    triggerError(busyError);

    expect(screen.getByText('Camera Is Busy')).toBeInTheDocument();
    const retryBtn = screen.getByRole('button', { name: /retry/i });
    fireEvent.click(retryBtn);

    expect(mockState.mountCount).toBe(2);
    expect(screen.queryByText('Camera Is Busy')).not.toBeInTheDocument();
  });

  it('renders permission guidance without Retry on NotAllowedError', () => {
    render(<BarcodeScannerModal isOpen={true} onClose={vi.fn()} onScan={vi.fn()} />);

    const deniedError = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    triggerError(deniedError);

    expect(screen.getByText('Camera Permission Denied')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
  });

  it('bypasses camera dedupe for manual barcode submissions', () => {
    const onScan = vi.fn();
    render(<BarcodeScannerModal isOpen={true} onClose={vi.fn()} onScan={onScan} />);

    triggerDecode('888001');

    const input = screen.getByLabelText('Enter barcode manually');
    const addBtn = screen.getByRole('button', { name: 'Add' });

    fireEvent.change(input, { target: { value: ' 888001 ' } });
    fireEvent.click(addBtn);
    fireEvent.change(input, { target: { value: '888001' } });
    fireEvent.click(addBtn);

    expect(onScan).toHaveBeenCalledTimes(3);
  });

  it('remounts ScannerCamera when document becomes visible again', () => {
    render(<BarcodeScannerModal isOpen={true} onClose={vi.fn()} onScan={vi.fn()} />);
    expect(mockState.mountCount).toBe(1);

    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(mockState.mountCount).toBe(2);
  });
});
