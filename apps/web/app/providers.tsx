"use client";

import { useState, type ReactNode } from "react";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { ThemeProvider } from "@/lib/themes/theme-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getQueryClient } from "@/lib/query/query-client";
import { queryPersister } from "@/lib/query/persister";

interface ProvidersProps {
  children: ReactNode;
}

export function Providers({ children }: ProvidersProps) {
  const [queryClient] = useState(() => getQueryClient());

  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister: queryPersister,
        maxAge: 1000 * 60 * 60, // 1h: persistido velho não vence o sync
        buster: "v2-sync", // expurga cache persistido da era sem dono/TTL
      }}
    >
      <ThemeProvider>
        <TooltipProvider delayDuration={150}>
          {children}
        </TooltipProvider>
      </ThemeProvider>
    </PersistQueryClientProvider>
  );
}
