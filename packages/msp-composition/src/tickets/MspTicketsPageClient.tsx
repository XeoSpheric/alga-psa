'use client';

import React, { useCallback } from 'react';
import TicketingDashboardContainer from '@alga-psa/tickets/components/TicketingDashboardContainer';
import dynamic from 'next/dynamic';
import type { IClient, IContact } from '@alga-psa/types';

// Drawer-only components and their cross-feature provider stay out of the
// initial ticket list bundle until a technician opens a client or contact drawer.
const TicketClientDetailsDrawer = dynamic(
  () => import('./MspTicketEntityDrawers').then((mod) => mod.TicketClientDetailsDrawer),
  { ssr: false },
);
const TicketContactDetailsDrawer = dynamic(
  () => import('./MspTicketEntityDrawers').then((mod) => mod.TicketContactDetailsDrawer),
  { ssr: false },
);

type MspTicketsPageClientProps = Omit<
  React.ComponentProps<typeof TicketingDashboardContainer>,
  'renderClientDetails' | 'renderContactDetails'
>;

export default function MspTicketsPageClient(props: MspTicketsPageClientProps) {
  const renderClientDetails = useCallback(({ id, client }: { id: string; client: IClient }) => {
    return <TicketClientDetailsDrawer id={id} client={client} />;
  }, []);

  const renderContactDetails = useCallback(
    ({ id, contact, clients, userId }: { id: string; contact: IContact; clients: IClient[]; userId?: string }) => {
      return (
        <TicketContactDetailsDrawer
          id={id}
          contact={contact}
          clients={clients}
          userId={userId}
        />
      );
    },
    []
  );

  return (
    <TicketingDashboardContainer
      {...props}
      renderClientDetails={renderClientDetails}
      renderContactDetails={renderContactDetails}
    />
  );
}
