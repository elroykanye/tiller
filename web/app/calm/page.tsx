'use client';
// Tiller 0.2 Calm UI, on its own route while it is built. The current page at / keeps every working 0.1.0 surface until
// each one has a home here.
import './calm.css';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';

export default function CalmPage() {
  return <CalmFrame workspace={sampleWorkspace} />;
}
