'use client';

import { useEffect, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { it } from 'date-fns/locale';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import type { Asset, Transaction, TransactionType } from '@/types';
import { BASE_CURRENCY, computePosition, dayKey, lastPrice, oversoldBy, type FxRates } from '@/lib/portfolio';
import { lastAccountId, linkedCash, tradeTotal, type CashLeg } from '@/lib/trades';
import { notInFuture, optionalNumber, optionalNumberValue, optionalRate, parseDecimal, requiredDate, requiredNumber, thousandsHint, toInput, todayInput } from '@/lib/forms';
import { useRateOn } from '@/hooks/use-trade-rates';
import { RateField } from '@/components/forms/rate-field';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Form } from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/segmented';
import { TextField } from '@/components/forms/fields';
import { CashLegField, useCashLeg } from '@/components/forms/cash-leg-field';
import { Money } from '@/components/money';
import { formatNumber } from '@/lib/utils';

const baseSchema = z.object({
  date: requiredDate().refine(notInFuture, 'La data non può essere futura'),
  quantity: requiredNumber({ positive: true }),
  price: requiredNumber({ positive: true }),
  fees: optionalNumber({ min: 0 }),
  fxRate: optionalRate(),
});

type Values = z.infer<typeof baseSchema>;

interface TransactionDialogProps {
  asset: Asset | null;
  assets: Asset[];
  fx: FxRates;
  /** Operazione da modificare; se assente si registra una nuova operazione */
  transaction?: Transaction | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (assetId: string, tx: Omit<Transaction, 'id'>, cash: CashLeg | null, txId?: string) => Promise<boolean>;
}

export function TransactionDialog({ asset, assets, fx, transaction, open, onOpenChange, onSubmit }: TransactionDialogProps) {
  const [type, setType] = useState<TransactionType>('buy');
  const isEdit = !!transaction;
  const schema = baseSchema.superRefine((v, ctx) => {
    const quantity = parseDecimal(v.quantity);
    const id = transaction?.id ?? 'new';
    const oversold = oversoldBy(asset?.transactions ?? [], { id, type, date: v.date, quantity, price: parseDecimal(v.price) });
    if (!oversold) return;
    const day = format(parseISO(oversold.date), 'd MMM yyyy', { locale: it });
    // L'errore va sul campo che l'ha causato: se la quantità non è cambiata, è la data
    const field = transaction?.type === type && transaction.quantity === quantity ? 'date' : 'quantity';
    ctx.addIssue({
      code: 'custom',
      path: [field],
      message: oversold.id === id
        ? `Quantità disponibile al ${day}: ${formatNumber(oversold.available)}`
        : `La vendita del ${day} resterebbe scoperta: disponibili ${formatNumber(oversold.available)}`,
    });
  });

  const form = useForm<Values>({ resolver: zodResolver(schema) });
  const [date, quantity, price, fees, fxRate] = form.watch(['date', 'quantity', 'price', 'fees', 'fxRate']);
  const total = tradeTotal({ type, quantity: parseDecimal(quantity) || 0, price: parseDecimal(price) || 0, fees: parseDecimal(fees) || 0 });
  const currency = asset?.currency ?? BASE_CURRENCY;
  const dayRate = useRateOn(currency, date || todayInput(), fx, open);
  const cashLeg = useCashLeg({
    assets,
    fx,
    dayRate,
    currency,
    assetId: asset?.id,
    tx: { id: transaction?.id, type, date: date || todayInput() },
    total,
  });
  // Con un conto in euro il cambio è già nell'importo addebitato o accreditato
  const showRate = currency !== BASE_CURRENCY && cashLeg.account?.currency !== BASE_CURRENCY;

  useEffect(() => {
    if (!open || !asset) return;
    if (transaction) {
      setType(transaction.type);
      form.reset({
        date: dayKey(transaction.date) ?? todayInput(),
        quantity: toInput(transaction.quantity),
        price: toInput(transaction.price, 6),
        fees: toInput(transaction.fees),
        fxRate: toInput(transaction.fxRate),
      });
      const linked = linkedCash(assets, asset.id, transaction.id);
      const before = tradeTotal(transaction);
      cashLeg.reset(linked?.account.id ?? null, linked && before > 0 ? Math.abs(linked.movement.amount) / before : undefined);
    } else {
      setType('buy');
      form.reset({ date: todayInput(), quantity: '', price: toInput(lastPrice(asset), 4), fees: '', fxRate: '' });
      cashLeg.reset(lastAccountId(assets, asset));
    }
    // Solo all'apertura: un aggiornamento dei prezzi non deve cancellare ciò che si sta scrivendo
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, asset?.id, transaction?.id]);

  if (!asset) return null;

  async function submit(v: Values) {
    if (!cashLeg.valid) return;
    const ok = await onSubmit(asset!.id, {
      type,
      date: v.date,
      quantity: parseDecimal(v.quantity),
      price: parseDecimal(v.price),
      fees: optionalNumberValue(v.fees),
      fxRate: showRate ? optionalNumberValue(v.fxRate?.trim()) : undefined,
    }, cashLeg.leg, transaction?.id);
    if (ok) onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{isEdit ? 'Modifica operazione' : 'Registra operazione'}</DialogTitle>
          <DialogDescription>
            {asset.name} · in portafoglio {formatNumber(computePosition(asset.transactions).quantity)}
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(submit)} className="space-y-4">
            <Segmented
              options={[{ value: 'buy', label: 'Acquisto' }, { value: 'sell', label: 'Vendita' }]}
              value={type}
              onChange={v => { setType(v); form.clearErrors(); }}
              ariaLabel="Tipo di operazione"
              className="w-full [&>button]:flex-1"
            />
            <div className="grid grid-cols-2 gap-3">
              <TextField control={form.control} name="quantity" label="Quantità" inputMode="decimal" description={thousandsHint(quantity)} autoFocus={!isEdit} />
              <TextField control={form.control} name="price" label="Prezzo unitario" inputMode="decimal" description={thousandsHint(price)} suffix={asset.currency} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <TextField control={form.control} name="date" label="Data" type="date" max={todayInput()} />
              <TextField control={form.control} name="fees" label="Commissioni" inputMode="decimal" description={thousandsHint(fees)} suffix={asset.currency} placeholder="0" />
            </div>
            <CashLegField state={cashLeg} showErrors={form.formState.isSubmitted} />
            {showRate && <RateField control={form.control} name="fxRate" value={fxRate} currency={currency} date={date} dayRate={dayRate} />}
            <div className="flex items-center justify-between rounded-lg bg-muted/60 px-3 py-2 text-sm">
              <span className="text-muted-foreground">{type === 'buy' ? 'Totale da investire' : 'Incasso netto'}</span>
              <Money value={total} currency={asset.currency} className="font-semibold" />
            </div>
            <DialogFooter>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {isEdit ? 'Salva modifiche' : type === 'buy' ? 'Registra acquisto' : 'Registra vendita'}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
