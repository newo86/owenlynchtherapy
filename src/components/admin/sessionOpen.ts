'use client';

// How a row opens its session: the desktop session panel, or the phone session
// page. AdminShell and PhoneApp each provide their own; where nothing is
// provided, rows simply don't offer "Open session".
import { createContext, useContext } from 'react';

export const OpenSessionContext = createContext<((sessionId: string) => void) | null>(null);
export const useOpenSession = () => useContext(OpenSessionContext);
