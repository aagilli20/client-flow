'use client';

import React, { useEffect, useState } from 'react';
import { Copy, ExternalLink, Sparkles } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { emailLink, phoneLink, socialLink } from '@/lib/contact-link';
import { availableChannels, type SuggestPerson } from '@/lib/ai/person';
import { AiRequestError, requestSuggestions } from '@/lib/ai/request';
import { CHANNEL_LABELS, MAX_MESSAGE_CHARS, TONE_LABELS, type Channel, type Suggestion } from '@/lib/ai/schema';
import { Spinner } from './shared';
import { useToast } from './Toast';

interface Draft extends Suggestion {
  /** Texto editable (arranca con la sugerencia). */
  edited: string;
}

/** Sugiere mensajes de seguimiento con IA. El usuario siempre los revisa y edita antes de enviarlos: nada se envía solo. */
export default function SuggestMessageDialog({ open, onOpenChange, person }: { open: boolean; onOpenChange: (o: boolean) => void; person: SuggestPerson | null }) {
  const toast = useToast();
  const [channel, setChannel] = useState<Channel>('whatsapp');
  const [lastReply, setLastReply] = useState('');
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; retry: boolean } | null>(null);

  const channels = person ? availableChannels(person) : [];

  // Al abrir con otra persona, se parte de cero.
  useEffect(() => {
    if (open && person) {
      setChannel(availableChannels(person)[0] ?? 'whatsapp');
      setLastReply('');
      setDrafts([]);
      setError(null);
      setLoading(false);
    }
  }, [open, person]);

  if (!person) return null;
  const firstName = person.base.name.split(' ')[0];

  const generate = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await requestSuggestions({ ...person.base, channel, lastReply: lastReply.trim() || undefined });
      setDrafts(list.map((s) => ({ ...s, edited: s.text })));
    } catch (e) {
      const err = e instanceof AiRequestError ? e : null;
      // Reintentar sirve para errores pasajeros, no para límites ni configuración.
      const retry = !err || ['network', 'busy', 'upstream', 'invalid', 'truncated', 'internal'].includes(err.code);
      setError({ message: err?.message ?? 'No se pudo generar la sugerencia. Intentá de nuevo.', retry });
    } finally {
      setLoading(false);
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Mensaje copiado');
    } catch {
      toast.error('No se pudo copiar. Seleccioná el texto manualmente.');
    }
  };

  const sendLink = (text: string): string | null => {
    if (channel === 'whatsapp') {
      const base = phoneLink(person.phone);
      return base ? `${base}?text=${encodeURIComponent(text)}` : null;
    }
    if (channel === 'email') {
      const base = emailLink(person.email);
      return base ? `${base}?body=${encodeURIComponent(text)}` : null;
    }
    return socialLink(person.social); // Instagram no permite precargar texto: se copia y se pega
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogTitle className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-orange-500" /> Sugerir mensaje para {firstName}
        </DialogTitle>
        <DialogDescription className="mt-1">Te propongo 3 opciones. Revisalas y editalas antes de enviar: nada se manda solo.</DialogDescription>

        <div className="mt-4 space-y-4">
          <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Canal
              <select value={channel} onChange={(e) => setChannel(e.target.value as Channel)} className="input-field" disabled={loading}>
                {channels.map((c) => (
                  <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              ¿Qué te respondió? <span className="font-normal text-muted-foreground">(opcional, para contestar una objeción)</span>
              <textarea
                value={lastReply}
                onChange={(e) => setLastReply(e.target.value)}
                rows={2}
                maxLength={600}
                placeholder="Ej. Me parece caro, lo voy a pensar"
                className="input-field"
                disabled={loading}
              />
            </label>
          </div>

          <button className="btn-accent w-full sm:w-auto" onClick={() => void generate()} disabled={loading}>
            {loading ? <Spinner /> : <Sparkles className="h-4 w-4" />} {loading ? 'Pensando…' : drafts.length > 0 ? 'Generar otras opciones' : 'Generar sugerencias'}
          </button>

          {error && (
            <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
              {error.message}
              {error.retry && (
                <button className="ml-2 font-medium underline underline-offset-2" onClick={() => void generate()} disabled={loading}>Reintentar</button>
              )}
            </div>
          )}

          {drafts.length > 0 && (
            <ul className="space-y-3" aria-live="polite">
              {drafts.map((d, i) => {
                const link = sendLink(d.edited);
                const over = d.edited.length > MAX_MESSAGE_CHARS;
                return (
                  <li key={d.tone} className="rounded-xl border p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="badge-orange">{TONE_LABELS[d.tone]}</span>
                      <span className={`text-xs tabular-nums ${over ? 'text-red-600' : 'text-muted-foreground'}`}>{d.edited.length}/{MAX_MESSAGE_CHARS}</span>
                    </div>
                    <textarea
                      aria-label={`Mensaje ${TONE_LABELS[d.tone]}`}
                      value={d.edited}
                      onChange={(e) => setDrafts((list) => list.map((x, j) => (j === i ? { ...x, edited: e.target.value } : x)))}
                      rows={4}
                      className="input-field"
                    />
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button className="btn-ghost btn-sm" onClick={() => void copy(d.edited)}>
                        <Copy className="h-3.5 w-3.5" /> Copiar
                      </button>
                      {link && (
                        <a className="btn-ghost btn-sm" href={link} target="_blank" rel="noopener noreferrer">
                          <ExternalLink className="h-3.5 w-3.5" /> {channel === 'instagram' ? 'Abrir perfil' : channel === 'email' ? 'Abrir en mail' : 'Abrir en WhatsApp'}
                        </a>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <p className="text-xs text-muted-foreground">
            Para redactar se envían a un modelo de IA (a través de un proveedor externo) el nombre de pila, la etapa, las notas y lo que pegues arriba. No se envían teléfono, email ni usuarios de redes.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
