'use client';

import React, { createContext, useContext } from 'react';

export interface CallIntentTarget {
  ticketId: string;
}

export interface ThreecxCallLinkState {
  connected: boolean;
  extension: string | null;
}

/** Same shape as 3CX: the provider is connected and the user has an extension. */
export type YeastarCallLinkState = ThreecxCallLinkState;

export type PlaceThreecxCall = (
  input: { phoneNumber: string; ticketId?: string | null },
) => void | Promise<void>;

export type PlaceYeastarCall = PlaceThreecxCall;
export const TELEPHONY_CONNECTION_CHANGED = 'telephony-connection-changed';

export interface CallLinkContextValue {
  teamsCallEnabled: boolean;
  teamsPhoneConnected: boolean;
  zoomPhoneConnected?: boolean;
  recordCallIntent?: (input: CallIntentTarget & { phoneNumber: string; provider?: 'zoom-phone' }) => void | Promise<void>;
  threecx: ThreecxCallLinkState;
  placeThreecxCall?: PlaceThreecxCall;
  yeastar: YeastarCallLinkState;
  placeYeastarCall?: PlaceYeastarCall;
}

const NO_THREECX: ThreecxCallLinkState = { connected: false, extension: null };
const NO_YEASTAR: YeastarCallLinkState = { connected: false, extension: null };

const CallLinkContext = createContext<CallLinkContextValue>({
  teamsCallEnabled: false,
  teamsPhoneConnected: false,
  threecx: NO_THREECX,
  yeastar: NO_YEASTAR,
});

export function CallLinkProvider({
  teamsCallEnabled,
  teamsPhoneConnected = false,
  zoomPhoneConnected = false,
  recordCallIntent,
  threecx = NO_THREECX,
  placeThreecxCall,
  yeastar = NO_YEASTAR,
  placeYeastarCall,
  children,
}: {
  teamsCallEnabled: boolean;
  teamsPhoneConnected?: boolean;
  zoomPhoneConnected?: boolean;
  recordCallIntent?: CallLinkContextValue['recordCallIntent'];
  threecx?: ThreecxCallLinkState;
  placeThreecxCall?: PlaceThreecxCall;
  yeastar?: YeastarCallLinkState;
  placeYeastarCall?: PlaceYeastarCall;
  children: React.ReactNode;
}) {
  return (
    <CallLinkContext.Provider
      value={{
        teamsCallEnabled,
        zoomPhoneConnected,
        teamsPhoneConnected,
        recordCallIntent,
        threecx,
        placeThreecxCall,
        yeastar,
        placeYeastarCall,
      }}
    >
      {children}
    </CallLinkContext.Provider>
  );
}

export function useCallLinkContext(): CallLinkContextValue {
  return useContext(CallLinkContext);
}
