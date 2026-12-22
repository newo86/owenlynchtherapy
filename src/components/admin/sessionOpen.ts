'use client';

// How a row opens its session: the desktop session panel, or the phone session
// page. AdminShell and PhoneApp each provide their own; where nothing is
// provided, rows simply don't offer "Open session". 'paid' opens it on the
// "Mark as paid" choice.
import { createContext, useContext } from 'react';

export const OpenSessionContext = createContext<((sessionId: string, option?: 'paid') => void) | null>(null);
export const useOpenSession = () => useContext(OpenSessionContext);
