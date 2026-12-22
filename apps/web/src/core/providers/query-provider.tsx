'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { useState, ReactNode, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { Toaster } from 'sonner';
import { wakeAllServices } from '@/lib/wake-services';
import { useAuthStore } from '@/store/useAuthStore';
import { ChatBubble } from '@/modules/chat/components/ChatBubble';

function GlobalChatBubble() {
  const { accessToken, user } = useAuthStore();
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) return null;
  if (pathname?.startsWith('/vendor/chat') || pathname?.startsWith('/account/messages')) {
    return null;
  }

  return <ChatBubble token={accessToken || undefined} currentUserId={user?._id} />;
}

export function QueryProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    wakeAllServices();
  }, []);

  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60 * 1000,
            refetchOnWindowFocus: false,
          },
        },
      })
  );

  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <GlobalChatBubble />
      <Toaster position="top-right" richColors theme="dark" />
      <ReactQueryDevtools initialIsOpen={false} />
    </QueryClientProvider>
  );
}

