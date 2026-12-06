'use client';
// The main screen is Calm (Elroy, 6 Dec 20:00Z): the open or last project, or Calm's empty state with Add project.
// The classic workspace lives at /classic and stays one command away.
import './calm/calm.css';
import './calm/calm-team.css';
import { useEffect, useState } from 'react';
import { CalmHome } from './calm/home-page';

export default function Home() {
  const [where, setWhere] = useState<{ search: string; selection: string | null } | null>(null);
  useEffect(() => {
    let selection: string | null = null;
    try { selection = localStorage.getItem('tiller.selection'); } catch { /* no storage: no saved selection */ }
    setWhere({ search: window.location.search, selection });
  }, []);
  return where ? <CalmHome search={where.search} selection={where.selection} /> : null;
}
