'use client';

import { useEffect, useRef, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { it } from 'date-fns/locale';
import { AlertTriangle, FileUp, Loader2 } from 'lucide-react';
import type { Asset } from '@/types';
import { createBackup, parseBackup, type RestorePlan } from '@/lib/backup';
import { download } from '@/lib/download';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

export interface RestoreActions {
  onPrepareRestore: (backup: Asset[]) => Promise<{ current: Asset[]; plan: RestorePlan }>;
  onRestore: (plan: RestorePlan) => Promise<boolean>;
}

interface Preview {
  exportedAt?: string;
  /** Dati attuali, salvati in un file prima di sostituirli */
  current: Asset[];
  plan: RestorePlan;
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString('it-IT')} ${n === 1 ? one : many}`;
const total = (assets: Asset[], field: 'transactions' | 'cashMovements') => assets.reduce((sum, a) => sum + (a[field]?.length ?? 0), 0);

export function RestoreDialog({ open, onOpenChange, onPrepareRestore, onRestore }: { open: boolean; onOpenChange: (open: boolean) => void } & RestoreActions) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setError(null);
  }, [open]);

  async function read(file: File | undefined) {
    if (!file) return;
    setPreview(null);
    setError(null);
    setBusy(true);
    try {
      const result = parseBackup(await file.text());
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setPreview({ exportedAt: result.backup.exportedAt, ...(await onPrepareRestore(result.backup.assets)) });
    } catch (e) {
      console.error('Lettura del backup non riuscita', e);
      setError('Impossibile leggere il file o i dati attuali. Controlla la connessione e riprova.');
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!preview) return;
    setBusy(true);
    if (preview.current.length) {
      download(`folium-prima-del-ripristino-${format(new Date(), 'yyyy-MM-dd-HHmm')}.json`, createBackup(preview.current), 'application/json');
    }
    const ok = await onRestore(preview.plan);
    setBusy(false);
    if (ok) onOpenChange(false);
  }

  const plan = preview?.plan;
  const changes = plan ? plan.create.length + plan.update.length + plan.remove.length : 0;

  return (
    // Durante la scrittura la finestra resta aperta, per mostrarne l'esito
    <Dialog open={open} onOpenChange={value => !busy && onOpenChange(value)}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Ripristina da backup</DialogTitle>
          <DialogDescription>
            {preview
              ? preview.exportedAt ? `Backup del ${format(parseISO(preview.exportedAt), "d MMMM yyyy, HH:mm", { locale: it })}` : 'Backup senza data'
              : 'Scegli un file scaricato con «Scarica JSON».'}
          </DialogDescription>
        </DialogHeader>

        <input
          ref={input}
          type="file"
          accept=".json,application/json"
          className="hidden"
          aria-label="File di backup"
          onChange={e => { void read(e.target.files?.[0]); e.target.value = ''; }}
        />

        {error && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>{error} I tuoi dati non sono cambiati.</AlertDescription>
          </Alert>
        )}

        {!plan ? (
          <Button variant="outline" className="h-24 w-full border-dashed" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? <Loader2 className="animate-spin" /> : <FileUp />} {busy ? 'Lettura in corso…' : error ? 'Scegli un altro file' : 'Scegli il file'}
          </Button>
        ) : (
          <>
            <p className="text-sm">
              {[
                count(plan.assets.length, 'asset', 'asset'),
                count(total(plan.assets, 'transactions'), 'operazione', 'operazioni'),
                count(total(plan.assets, 'cashMovements'), 'movimento', 'movimenti'),
              ].join(' · ')}
            </p>
            {changes === 0 ? (
              <p className="rounded-lg bg-muted/50 p-3 text-sm">I dati attuali sono già uguali a quelli del backup: non c&apos;è nulla da ripristinare.</p>
            ) : (
              <>
                <dl className="divide-y rounded-lg border text-sm">
                  <Change label="Tornano" assets={plan.create} />
                  <Change label="Cambiano" assets={plan.update} />
                  <Change label="Spariscono" assets={plan.remove} destructive />
                  {plan.unchanged.length > 0 && (
                    <div className="flex gap-3 px-3 py-2.5">
                      <dt className="w-24 shrink-0 text-muted-foreground">Invariati</dt>
                      <dd className="tabular">{plan.unchanged.length}</dd>
                    </div>
                  )}
                </dl>
                <p className="text-sm text-muted-foreground">
                  Ciò che hai inserito o modificato dopo questo backup andrà perso.
                  {preview.current.length > 0 && ' Prima della sostituzione viene scaricata una copia dei dati attuali, con cui puoi tornare indietro.'}
                </p>
              </>
            )}
            <DialogFooter className="gap-2 sm:gap-0">
              <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>{changes ? 'Annulla' : 'Chiudi'}</Button>
              {changes > 0 && (
                <Button variant="destructive" disabled={busy} onClick={confirm}>
                  {busy && <Loader2 className="animate-spin" />} Sostituisci i dati
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Change({ label, assets, destructive }: { label: string; assets: Asset[]; destructive?: boolean }) {
  if (assets.length === 0) return null;
  return (
    <div className="flex gap-3 px-3 py-2.5">
      <dt className={destructive ? 'w-24 shrink-0 font-medium text-destructive' : 'w-24 shrink-0 text-muted-foreground'}>{label}</dt>
      <dd className="min-w-0 break-words">{assets.map(a => a.name).join(', ')}</dd>
    </div>
  );
}
