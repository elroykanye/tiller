'use client';
import {createContext} from 'react';

export type SessionOrigin={session:string;entry:string};
export const SessionOriginContext=createContext<{
  project?:string;
  origin?:SessionOrigin;
  open?:(session:string,entry:string)=>void;
}>({});
