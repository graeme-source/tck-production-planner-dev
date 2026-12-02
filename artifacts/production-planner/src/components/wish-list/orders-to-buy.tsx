/**
 * Orders page: approved Wish List items sent across to be bought (Graeme,
 * 2 Dec 2026: "send it to the orders page with the link. It's an ad hoc
 * order… gets ordered by whoever does production plans next"). Each stays
 * here until someone marks it ordered; the Wish List then shows who and when.
 */
import { Link } from "wouter";
import { Check, ExternalLink, Gift, Loader2 } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { feedTimestamp } from "@/lib/feed-time";
import { useMarkWishOrderedFromOrders, useWishListForOrders } from "@/hooks/use-wish-list";
import { WISH_LIST_NAME, formatPence, vatWord, type WishListItem } from "@/lib/wish-list";

function ToBuy({ item, canOrder }: { item: WishListItem; canOrder: boolean }) {
  const ordered = useMarkWishOrderedFromOrders();
  const price = formatPence(item.pricePence, item.currency);
  const name = <>{item.title}{item.quantity > 1 && <span className="text-muted-foreground font-semibold"> × {item.quantity}</span>}</>;
  return (
    <li className="rounded-xl border border-border bg-card p-3 flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="min-w-0 flex-1 basis-64">
        {item.url ? (
          <a href={item.url} target="_blank" rel="noopener noreferrer" className="text-base font-bold break-words underline underline-offset-4">
            {name} <ExternalLink className="inline w-4 h-4 align-baseline text-muted-foreground" />
          </a>
        ) : (
          <p className="text-base font-bold break-words">{name} <span className="font-normal text-muted-foreground">(no link)</span></p>
        )}
        <p className="text-sm text-muted-foreground">
          {[
            item.storeName,
            price ? `${price}${vatWord(item.priceIncludesVat) ? ` ${vatWord(item.priceIncludesVat)}` : ""}${item.quantity > 1 ? " each" : ""}` : null,
            item.createdByName ? `asked for by ${item.createdByName}` : null,
            item.sentToOrdersByName ? `approved to buy by ${item.sentToOrdersByName}${item.sentToOrdersAt ? `, ${feedTimestamp(item.sentToOrdersAt)}` : ""}` : null,
          ].filter(Boolean).join(" · ")}
        </p>
        {item.notes && <p className="text-sm whitespace-pre-wrap break-words">{item.notes}</p>}
        {item.statusNote && <p className="text-sm whitespace-pre-wrap break-words"><b>Note:</b> {item.statusNote}</p>}
      </div>
      {canOrder && (
        <button type="button" disabled={ordered.isPending}
          onClick={() => ordered.mutate(item.id, {
            onSuccess: () => toast({ title: `Marked ordered: ${item.title}`, description: `It now shows as ordered on the ${WISH_LIST_NAME}.` }),
            onError: (e: Error) => toast({ title: "Not marked — try again", description: e.message, variant: "destructive" }),
          })}
          className="h-11 px-4 rounded-xl bg-primary text-primary-foreground font-bold flex items-center gap-2 disabled:opacity-50">
          {ordered.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} I've ordered it
        </button>
      )}
    </li>
  );
}

export function WishListToBuy() {
  const { data } = useWishListForOrders();
  const items = data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <div className="rounded-2xl border-2 border-amber-500 bg-card p-4 space-y-3">
      <div>
        <p className="flex items-center gap-2 text-lg font-display font-bold">
          <Gift className="w-5 h-5 text-pink-500 flex-shrink-0" />
          {items.length === 1 ? "1 one-off thing to buy" : `${items.length} one-off things to buy`}
        </p>
        <p className="text-sm text-muted-foreground">
          Approved from the <Link href="/wish-list" className="underline underline-offset-4">{WISH_LIST_NAME}</Link>. Buy each from its link, then tap "I've ordered it".
          {data && !data.canOrder && " A manager marks these ordered."}
        </p>
      </div>
      <ul className="space-y-2">
        {items.map(i => <ToBuy key={i.id} item={i} canOrder={data?.canOrder ?? false} />)}
      </ul>
    </div>
  );
}
