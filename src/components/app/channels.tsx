'use client';

import React from 'react';
import { ExternalLink, Globe, Mail, MessageCircle } from 'lucide-react';
import { emailLink, phoneLink, socialLink } from '@/lib/contact-link';

/** Botón "Ir" junto a un campo de contacto: link si el valor es válido, deshabilitado si no. */
export function GoButton({ href, title, empty }: { href: string | null; title: string; empty: string }) {
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className="btn-ghost shrink-0" title={title}>
      Ir <ExternalLink className="h-3.5 w-3.5" />
    </a>
  ) : (
    <span aria-disabled="true" className="btn-ghost shrink-0 cursor-not-allowed opacity-50" title={empty}>
      Ir <ExternalLink className="h-3.5 w-3.5" />
    </span>
  );
}

/** Iconos de acceso rápido (WhatsApp / red social / email) de una persona, solo los canales que tiene. */
export function ChannelLinks({ name, phone, social, email }: { name: string; phone?: string; social?: string; email?: string }) {
  const links = [
    { href: phoneLink(phone), label: 'WhatsApp', icon: MessageCircle },
    { href: socialLink(social), label: 'Red social', icon: Globe },
    { href: emailLink(email), label: 'Email', icon: Mail },
  ].filter((l): l is { href: string; label: string; icon: typeof Globe } => !!l.href);
  return (
    <>
      {links.map(({ href, label, icon: Icon }) => (
        <a
          key={label}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${label} de ${name}`}
          title={label}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Icon className="h-4 w-4" />
        </a>
      ))}
    </>
  );
}
