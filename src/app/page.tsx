// app/page.tsx
'use client';

import { useState, useEffect, useRef } from 'react';
import Peer from 'simple-peer';
import { v4 as uuidv4 } from 'uuid';
import { QRCodeCanvas } from 'qrcode.react';
import dynamic from 'next/dynamic';
import type { IDetectedBarcode } from '@yudiel/react-qr-scanner';
import { saveAs } from 'file-saver';

const Scanner = dynamic(() => import('@yudiel/react-qr-scanner').then(mod => mod.Scanner), {
  ssr: false,
});

interface FileInfo {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  sent: number;
  preview?: string; // data URL for thumbnail
}

interface IncomingFile {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  received: number;
  chunks: ArrayBuffer[];
  preview?: string; // data URL for thumbnail
}

export default function Home() {
  const [mode, setMode] = useState<'generate' | 'scan' | null>(null);
  const [room, setRoom] = useState<string | null>(null);
  const [peer, setPeer] = useState<Peer.Instance | null>(null);
  const [isInitiator, setIsInitiator] = useState(false);
  const [connected, setConnected] = useState(false);
  const [connectionState, setConnectionState] = useState<'idle' | 'connecting' | 'connected' | 'failed'>('idle');

  const [outgoingFiles, setOutgoingFiles] = useState<Map<string, FileInfo>>(new Map());
  const [incomingFiles, setIncomingFiles] = useState<Map<string, IncomingFile>>(new Map());
  const incomingFilesRef = useRef<Map<string, IncomingFile>>(new Map());

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dropZoneRef = useRef<HTMLDivElement>(null);

  // Generate preview thumbnail for supported file types
  const generatePreview = (file: File): Promise<string | undefined> => {
    return new Promise((resolve) => {
      if (file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target?.result as string);
        reader.readAsDataURL(file);
      } else if (file.type === 'application/pdf') {
        resolve('/icons/pdf.png'); // You can replace with a real PDF thumbnail generator if needed
      } else if (file.type.startsWith('video/')) {
        resolve('/icons/video.png');
      } else if (file.type.startsWith('audio/')) {
        resolve('/icons/audio.png');
      } else {
        resolve('/icons/file.png');
      }
    });
  };

  const processBinaryChunk = (fileId: string, buf: ArrayBuffer) => {
    setIncomingFiles(prevMap => {
      const prev = prevMap.get(fileId);
      if (!prev) return prevMap;

      const received = prev.received + buf.byteLength;
      const chunks = [...prev.chunks, buf];

      const updated = { ...prev, received, chunks };
      incomingFilesRef.current.set(fileId, updated);

      if (received >= prev.size) {
        const blob = new Blob(chunks, { type: prev.mimeType });
        saveAs(blob, prev.name);
        incomingFilesRef.current.delete(fileId);
        const newMap = new Map(prevMap);
        newMap.delete(fileId);
        return newMap;
      }

      const newMap = new Map(prevMap);
      newMap.set(fileId, updated);
      return newMap;
    });
  };

  const handleIncomingData = (data: any) => {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch (e) {
      return;
    }

    if (msg.type === 'file-meta') {
      const fileId = msg.id;
      const file: IncomingFile = {
        id: fileId,
        name: msg.name,
        size: msg.size,
        mimeType: msg.mimeType || 'application/octet-stream',
        received: 0,
        chunks: [],
      };

      // Generate preview icon for incoming file
      if (msg.mimeType.startsWith('image/')) {
        file.preview = '/icons/image.png';
      } else if (msg.mimeType === 'application/pdf') {
        file.preview = '/icons/pdf.png';
      } else if (msg.mimeType.startsWith('video/')) {
        file.preview = '/icons/video.png';
      } else if (msg.mimeType.startsWith('audio/')) {
        file.preview = '/icons/audio.png';
      } else {
        file.preview = '/icons/file.png';
      }

      incomingFilesRef.current.set(fileId, file);
      setIncomingFiles(prev => new Map(prev).set(fileId, file));
      return;
    }

    if (msg.type === 'file-chunk') {
      const fileId = msg.fileId;
      const chunk = new Uint8Array(msg.data).buffer;
      if (incomingFilesRef.current.has(fileId)) {
        processBinaryChunk(fileId, chunk);
      }
    }
  };

  const createPeer = (initiator: boolean, roomId: string): Peer.Instance => {
    const p = new Peer({ initiator, trickle: true, channelConfig: { ordered: true } });

    p.on('signal', async (signalData) => {
      await fetch(`/api/signal/${roomId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(signalData),
      });
    });

    p.on('connect', () => {
      setConnected(true);
      setConnectionState('connected');
    });

    p.on('data', handleIncomingData);

    p.on('error', () => setConnectionState('failed'));
    p.on('close', () => setConnectionState('failed'));

    return p;
  };

  const generateQR = () => {
    const newRoom = uuidv4();
    setRoom(newRoom);
    setPeer(createPeer(true, newRoom));
    setIsInitiator(true);
    setMode('generate');
    setConnectionState('connecting');
  };

  const scannedRef = useRef(false);
  const handleScan = (detected: IDetectedBarcode[]) => {
    if (scannedRef.current || detected.length === 0) return;
    scannedRef.current = true;
    const text = detected[0].rawValue.trim();
    if (text) {
      setRoom(text);
      setPeer(createPeer(false, text));
      setIsInitiator(false);
      setMode(null);
      setConnectionState('connecting');
    }
  };

  useEffect(() => {
    if (!room || !peer || connectionState !== 'connecting') return;

    const interval = setInterval(async () => {
      if (!peer || peer.destroyed) return clearInterval(interval);

      try {
        const res = await fetch(`/api/signal/${room}`);
        const data = await res.json();

        if (peer && !peer.destroyed) {
          if (isInitiator && data.answer) peer.signal(data.answer);
          if (!isInitiator && data.offer) peer.signal(data.offer);
          data.candidates?.forEach((c: any) => c?.candidate && peer.signal(c));
        }
      } catch (err) {}
    }, 2000);

    return () => clearInterval(interval);
  }, [room, peer, isInitiator, connectionState]);

  const sendFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !peer || !connected) return;

    const CHUNK_SIZE = 64 * 1024;

    for (const file of Array.from(files)) {
      const fileId = uuidv4();

      // Generate preview
      const preview = await generatePreview(file);

      setOutgoingFiles(prev => new Map(prev).set(fileId, {
        id: fileId,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        sent: 0,
        preview,
      }));

      peer.send(JSON.stringify({
        type: 'file-meta',
        id: fileId,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
      }));

      let offset = 0;

      const sendNext = () => {
        if (offset >= file.size) {
          setOutgoingFiles(prev => {
            const newMap = new Map(prev);
            newMap.delete(fileId);
            return newMap;
          });
          return;
        }

        const slice = file.slice(offset, offset + CHUNK_SIZE);
        const reader = new FileReader();
        reader.onload = (e) => {
          if (e.target?.result instanceof ArrayBuffer) {
            peer.send(JSON.stringify({
              type: 'file-chunk',
              fileId,
              data: Array.from(new Uint8Array(e.target.result)),
            }));
            offset += e.target.result.byteLength;
            setOutgoingFiles(prev => {
              const info = prev.get(fileId);
              if (info) return new Map(prev).set(fileId, { ...info, sent: offset });
              return prev;
            });
            sendNext();
          }
        };
        reader.readAsArrayBuffer(slice);
      };

      setTimeout(sendNext, 300);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dropZoneRef.current?.style.setProperty('background-color', '#e6f4ff');
    dropZoneRef.current?.style.setProperty('transform', 'scale(1.02)');
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dropZoneRef.current?.style.setProperty('background-color', '');
    dropZoneRef.current?.style.setProperty('transform', '');
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    handleDragLeave(e);
    sendFiles(e.dataTransfer.files);
  };

  return (
    <div style={{
      minHeight: '100vh',
      background: 'linear-gradient(135deg, #f0f9ff 0%, #e0f2fe 100%)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      padding: '40px 20px'
    }}>
      <div style={{ maxWidth: '800px', margin: '0 auto' }}>
        {/* Header */}
        <header style={{ textAlign: 'center', marginBottom: '60px' }}>
          <h1 style={{
            fontSize: '4rem',
            background: 'linear-gradient(135deg, #0070f3, #00c6ff)',
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
            fontWeight: '800',
            margin: '0 0 16px'
          }}>
            ScanSend
          </h1>
          <p style={{ fontSize: '1.6rem', color: '#374151', marginBottom: '16px' }}>
            Instant Private File Sharing via QR Code
          </p>
          <p style={{ color: '#6b7280', maxWidth: '600px', margin: '0 auto' }}>
            Send files directly between devices – no servers, no accounts, fully encrypted.
          </p>
        </header>

        {/* Initial Actions */}
        {!mode && !room && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '24px' }}>
            <button onClick={generateQR} style={btnStyle}>
              <span style={{ fontSize: '1.8rem', marginRight: '12px' }}>📤</span>
              Generate QR to Send Files
            </button>
            <button onClick={() => setMode('scan')} style={btnStyle}>
              <span style={{ fontSize: '1.8rem', marginRight: '12px' }}>📥</span>
              Scan QR to Receive Files
            </button>
          </div>
        )}

        {/* QR Generate */}
        {mode === 'generate' && room && (
          <div style={{ textAlign: 'center', padding: '40px', background: 'white', borderRadius: '24px', boxShadow: '0 20px 60px rgba(0,0,0,0.1)' }}>
            <h2 style={{ fontSize: '2rem', color: '#111', marginBottom: '32px' }}>
              Ready to receive – Scan this QR code
            </h2>
            <div style={{ padding: '32px', background: '#f8f9fa', borderRadius: '20px', display: 'inline-block' }}>
              <QRCodeCanvas value={room} size={320} level="H" />
            </div>
            <p style={{ marginTop: '24px', color: '#666', fontSize: '1.1rem' }}>
              <strong>Room ID:</strong> {room}
            </p>
          </div>
        )}

        {/* QR Scan */}
        {mode === 'scan' && (
          <div style={{ textAlign: 'center' }}>
            <h2 style={{ fontSize: '2rem', marginBottom: '32px', color: '#111' }}>
              Scan the QR code
            </h2>
            <div style={{ maxWidth: '420px', margin: '0 auto', borderRadius: '20px', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.15)' }}>
              <Scanner onScan={handleScan} constraints={{ facingMode: 'environment' }} />
            </div>
            <button onClick={() => setMode(null)} style={{ ...btnStyle, marginTop: '32px', background: '#ef4444' }}>
              Cancel
            </button>
          </div>
        )}

        {/* Connection Status */}
        <div style={{ textAlign: 'center', margin: '40px 0' }}>
          {connectionState === 'connecting' && (
            <p style={{ fontSize: '1.4rem', color: '#f59e0b' }}>
              <span style={{ display: 'inline-block', animation: 'pulse 1.5s infinite' }}>🔄</span> Connecting...
            </p>
          )}
          {connectionState === 'connected' && (
            <p style={{ fontSize: '1.6rem', color: '#10b981', fontWeight: 'bold' }}>
              ✓ Connected – Ready to transfer!
            </p>
          )}
          {connectionState === 'failed' && (
            <p style={{ fontSize: '1.4rem', color: '#ef4444' }}>
              ✗ Connection failed – Try again
            </p>
          )}
        </div>

        {/* Drag & Drop + File Picker */}
        {connected && (
          <div style={{ margin: '60px 0' }}>
            <input type="file" ref={fileInputRef} multiple onChange={(e) => sendFiles(e.target.files)} style={{ display: 'none' }} />

            <div
              ref={dropZoneRef}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              style={{
                border: '4px dashed #60a5fa',
                borderRadius: '24px',
                padding: '80px 40px',
                backgroundColor: '#f0f9ff',
                textAlign: 'center',
                cursor: 'pointer',
                transition: 'all 0.3s ease',
                boxShadow: '0 10px 30px rgba(96,165,250,0.2)'
              }}
            >
              <div style={{ fontSize: '4rem', marginBottom: '24px' }}>📤</div>
              <h3 style={{ fontSize: '1.8rem', color: '#1e40af', margin: '0 0 16px' }}>
                Drop files here
              </h3>
              <p style={{ color: '#64748b', fontSize: '1.2rem' }}>
                or click to select multiple files
              </p>
            </div>
          </div>
        )}

        {/* Outgoing Files with Thumbnails */}
        {outgoingFiles.size > 0 && (
          <section style={{ margin: '60px 0' }}>
            <h2 style={{ fontSize: '2.2rem', color: '#16a34a', textAlign: 'center', marginBottom: '32px' }}>
              📤 Sending ({outgoingFiles.size})
            </h2>
            <div style={{ display: 'grid', gap: '24px' }}>
              {Array.from(outgoingFiles.values()).map((file) => (
                <div key={file.id} style={progressCardStyle('#16a34a', '#f0fdf4')}>
                  <div style={{ display: 'flex', gap: '20px', alignItems: 'center' }}>
                    {file.preview ? (
                      <img
                        src={file.preview}
                        alt={file.name}
                        style={{ width: '80px', height: '80px', objectFit: 'cover', borderRadius: '12px', background: '#fff' }}
                      />
                    ) : (
                      <div style={{ width: '80px', height: '80px', background: '#e0e0e0', borderRadius: '12px' }} />
                    )}
                    <div style={{ flex: 1 }}>
                      <h4 style={{ margin: '0 0 8px', fontSize: '1.3rem' }}>{file.name}</h4>
                      <p style={{ margin: '0', color: '#4b5563' }}>
                        {(file.size / 1024 / 1024).toFixed(2)} MB
                      </p>
                    </div>
                    <span style={{ color: '#16a34a', fontWeight: 'bold', fontSize: '1.4rem' }}>
                      {((file.sent / file.size) * 100).toFixed(1)}%
                    </span>
                  </div>

                  <progress value={file.sent} max={file.size} style={progressBarStyle} />

                  <p style={{ textAlign: 'center', margin: '12px 0 0', color: '#4b5563' }}>
                    {(file.sent / 1024 / 1024).toFixed(2)} / {(file.size / 1024 / 1024).toFixed(2)} MB
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Incoming Files with Thumbnails */}
        {incomingFiles.size > 0 && (
          <section style={{ margin: '60px 0' }}>
            <h2 style={{ fontSize: '2.2rem', color: '#0070f3', textAlign: 'center', marginBottom: '32px' }}>
              📥 Receiving ({incomingFiles.size})
            </h2>
            <div style={{ display: 'grid', gap: '24px' }}>
              {Array.from(incomingFiles.values()).map((file) => (
                <div key={file.id} style={progressCardStyle('#0070f3', '#f0f8ff')}>
                  <div style={{ display: 'flex', gap: '20px', alignItems: 'center' }}>
                    {file.preview ? (
                      <div style={{
                        width: '80px',
                        height: '80px',
                        borderRadius: '12px',
                        background: `url(${file.preview}) center/cover no-repeat`,
                        border: '1px solid #ddd'
                      }} />
                    ) : (
                      <div style={{ width: '80px', height: '80px', background: '#e0e0e0', borderRadius: '12px' }} />
                    )}
                    <div style={{ flex: 1 }}>
                      <h4 style={{ margin: '0 0 8px', fontSize: '1.3rem' }}>{file.name}</h4>
                      <p style={{ margin: '0', color: '#4b5563' }}>
                        {(file.size / 1024 / 1024).toFixed(2)} MB
                      </p>
                    </div>
                    <span style={{ color: '#0070f3', fontWeight: 'bold', fontSize: '1.4rem' }}>
                      {((file.received / file.size) * 100).toFixed(1)}%
                    </span>
                  </div>

                  <progress value={file.received} max={file.size} style={progressBarStyle} />

                  <p style={{ textAlign: 'center', margin: '12px 0 0', color: '#4b5563' }}>
                    {(file.received / 1024 / 1024).toFixed(2)} / {(file.size / 1024 / 1024).toFixed(2)} MB
                  </p>

                  {file.received >= file.size && (
                    <p style={{ textAlign: 'center', color: '#10b981', fontWeight: 'bold', marginTop: '12px' }}>
                      ✅ Downloaded successfully!
                    </p>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Footer */}
        <footer style={{ textAlign: 'center', marginTop: '100px', color: '#9ca3af', fontSize: '0.95rem' }}>
          <p>🔒 100% Peer-to-Peer • End-to-end Encrypted • No data stored</p>
          <p>Best on the same Wi-Fi • Works worldwide via internet fallback</p>
        </footer>
      </div>
    </div>
  );
}

const btnStyle: React.CSSProperties = {
  padding: '18px 40px',
  fontSize: '1.3rem',
  borderRadius: '16px',
  border: 'none',
  background: 'linear-gradient(135deg, #0070f3, #00c6ff)',
  color: 'white',
  cursor: 'pointer',
  boxShadow: '0 10px 30px rgba(0,112,243,0.3)',
  transition: 'all 0.3s ease',
  fontWeight: '600'
};

const progressCardStyle = (color: string, bg: string): React.CSSProperties => ({
  background: bg,
  border: `4px solid ${color}`,
  borderRadius: '20px',
  padding: '28px',
  boxShadow: '0 15px 40px rgba(0,0,0,0.1)',
  transition: 'transform 0.2s ease'
});

const progressBarStyle: React.CSSProperties = {
  width: '100%',
  height: '20px',
  borderRadius: '10px',
  backgroundColor: '#e5e7eb'
};