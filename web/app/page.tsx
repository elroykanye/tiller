'use client';
// The app's one page: the frame on the open or last project (?project= picks one), or the empty state with Add project.
import './ui/look.css';
import './ui/look-team.css';
import { useEffect, useState } from 'react';
import { CalmHome } from './ui/home-page';
import { SELECTION_KEY } from './ui/home';

export default function Home() {
  const [where, setWhere] = useState<{ search: string; selection: string | null } | null>(null);
  useEffect(() => {
    let selection: string | null = null;
    try { selection = localStorage.getItem(SELECTION_KEY); } catch { /* no storage: no saved selection */ }
    setWhere({ search: window.location.search, selection });
  }, []);
  return where ? <CalmHome search={where.search} selection={where.selection} /> : null;
}
