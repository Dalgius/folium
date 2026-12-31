'use client';

import { useId, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { it } from 'date-fns/locale';
import type { Asset, Transaction } from '@/types';
import { BASE_CURRENCY, type FxRates } from '@/lib/portfolio';
import { cashAccounts, previewCash, resolveCash, type CashLeg } from '@/lib/trades';
import { toInput } from '@/lib/forms';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Money } from '@/components/money';

const NONE = 'none';

interface CashLegOptions {
  assets: Asset[];
  fx: FxRates;
  /** Cambio in euro del titolo nel giorno dell'operazione, se noto */
  dayRate?: number | null;
  /** Valuta del titolo */
  currency: string;
  /** Titolo dell'operazione; manca se deve ancora essere aggiunto */
  assetId?: string;
  tx: Pick<Transaction, 'type' | 'date'> & { id?: string };
  /** Totale dell'operazione, commissioni comprese */
  total: number;
}

/** Stato del conto collegato a un'operazione: conto scelto e importo nella sua valuta. */
export function useCashLeg({ assets, fx, dayRate, currency, assetId = '', tx, total }: CashLegOptions) {
  const [accountId, setAccountId] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  // Cambio già applicato all'operazione in modifica: resta valido finché non si cambia conto
  const [rate, setRate] = useState<number | undefined>();

  const accounts = cashAccounts(assets);
  const account = accounts.find(a => a.id === accountId) ?? null;
  // Su un conto in euro l'importo si propone al cambio di quel giorno, non a quello di oggi
  const rates = dayRate && account?.currency === BASE_CURRENCY ? { ...fx, [currency]: dayRate } : fx;
  const cash = account ? resolveCash({ account, currency, total, fx: rates, rate, typed }) : null;
  const preview = account && cash?.amount != null && total !== 0
    ? previewCash(account, { assetId, tx: { ...tx, id: tx.id ?? '' }, amount: cash.amount })
    : null;

  return {
    type: tx.type,
    accounts,
    account,
    cash,
    typed,
    setTyped,
    preview,
    /** Conto scelto dall'utente */
    choose: (id: string | null) => { setAccountId(id); setTyped(null); setRate(undefined); },
    /** Valori di partenza all'apertura della finestra */
    reset: (id: string | null, initialRate?: number) => { setAccountId(id); setTyped(null); setRate(initialRate); },
    /** false se manca l'importo da registrare sul conto */
    valid: !account || cash?.amount != null,
    leg: account && cash?.amount != null ? { accountId: account.id, amount: cash.amount } as CashLeg : null,
  };
}

export function CashLegField({ state, showErrors }: { state: ReturnType<typeof useCashLeg>; showErrors?: boolean }) {
  const { type, accounts, account, cash, typed, setTyped, preview, choose, valid } = state;
  const id = useId();
  if (accounts.length === 0) return null;
  const invalid = !!showErrors && !valid;

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <Label htmlFor={`${id}-account`}>{type === 'buy' ? 'Paga da' : 'Accredita su'}</Label>
        {/* Radix può segnalare un valore vuoto quando le opzioni cambiano: lo si ignora */}
        <Select value={account?.id ?? NONE} onValueChange={v => v && choose(v === NONE ? null : v)}>
          <SelectTrigger id={`${id}-account`}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>Nessun conto</SelectItem>
            {accounts.map(a => (
              <SelectItem key={a.id} value={a.id}>{a.name}{a.currency !== 'EUR' && ` (${a.currency})`}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {account && cash && !cash.sameCurrency && (
        <div className="space-y-2">
          <Label htmlFor={`${id}-amount`}>{type === 'buy' ? 'Importo addebitato' : 'Importo accreditato'}</Label>
          <div className="relative">
            <Input
              id={`${id}-amount`}
              value={typed ?? toInput(cash.suggested, 2)}
              onChange={e => setTyped(e.target.value)}
              inputMode="decimal"
              autoComplete="off"
              className="pr-12 tabular"
              aria-invalid={invalid}
              aria-describedby={`${id}-hint`}
            />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">{account.currency}</span>
          </div>
          <p id={`${id}-hint`} className={invalid ? 'text-sm font-medium text-destructive' : 'text-xs text-muted-foreground'}>
            {invalid
              ? "Inserisci l'importo in valuta del conto"
              : cash.suggested === null
                ? "Cambio non disponibile: scrivi l'importo che risulta dalla banca."
                : "Proposto in base al cambio del giorno: correggilo con l'importo reale della banca."}
          </p>
        </div>
      )}

      {account && preview && (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {preview.covered ? (
            <>Il saldo registrato il {format(parseISO(preview.covered), 'd MMMM yyyy', { locale: it })} comprende già questa data: il saldo attuale non cambia.</>
          ) : (
            <>
              Saldo dopo {type === 'buy' ? "l'acquisto" : 'la vendita'}: <Money value={preview.balance} currency={account.currency} className="font-medium text-foreground" />
              {preview.balance < 0 && <span className="font-medium text-negative"> · il conto va sotto zero</span>}
            </>
          )}
        </p>
      )}
    </div>
  );
}
