'use client';

import React from 'react';
import ClientQuickView from '@alga-psa/clients/components/clients/ClientQuickView';
import ContactDetailsView from '@alga-psa/clients/components/contacts/ContactDetailsView';
import { MspClientQuickViewProvider } from '../clients/MspClientQuickViewProvider';
import type { IClient, IContact } from '@alga-psa/types';

export function TicketClientDetailsDrawer({ id, client }: { id: string; client: IClient }) {
  return (
    <MspClientQuickViewProvider>
      <ClientQuickView id={id} client={client} isInDrawer={true} quickView={true} />
    </MspClientQuickViewProvider>
  );
}

export function TicketContactDetailsDrawer({
  id,
  contact,
  clients,
  userId,
}: {
  id: string;
  contact: IContact;
  clients: IClient[];
  userId?: string;
}) {
  return (
    <MspClientQuickViewProvider>
      <ContactDetailsView
        id={id}
        initialContact={contact}
        clients={clients}
        isInDrawer={true}
        userId={userId}
        quickView={true}
        showDocuments={false}
        showInteractions={true}
        clientReadOnly={true}
      />
    </MspClientQuickViewProvider>
  );
}
