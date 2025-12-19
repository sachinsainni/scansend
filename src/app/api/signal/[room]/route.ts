// src/app/api/signal/[room]/route.ts

import { NextRequest, NextResponse } from 'next/server';

// In-memory store (replace with Redis/DB in production)
const signalingStore = new Map<string, any>();

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ room: string }> } // ← Note: Promise!
) {
  const { room } = await params; // ← Await here!
  const body = await request.json();

  let data = signalingStore.get(room) || { offer: null, answer: null, candidates: [] };

  if (body.type === 'offer') {
    data.offer = body;
  } else if (body.type === 'answer') {
    data.answer = body;
  } else if (body.type === 'candidate') {
    data.candidates.push(body);
  }

  signalingStore.set(room, data);

  return NextResponse.json({ success: true });
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ room: string }> }
) {
  const { room } = await params; // ← Await here too!

  const data = signalingStore.get(room) || { offer: null, answer: null, candidates: [] };

  return NextResponse.json(data);
}

// Optional: Clean up old rooms periodically (or on a timer)