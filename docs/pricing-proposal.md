# Comodel Pricing Proposal

Dec 2, 2026 · @Andrei

## Summary

Launch two plans: **Free**, and **Pro at €9/month** for the person who owns the models. A Pro user can share any model by link with **up to 5 people for free**. From the 6th person on, each one needs their own Pro plan.

Only one person per small team pays, and everyone they invite uses Comodel for free. That makes every shared link a way in for new users. Charge for more private models, full version history with migrations, and sharing. Give beta users 30 days' notice and a founding-member discount.

## Competitor pricing

All three main competitors charge about $8–25 a month for one person, and $59–75 a month for a small team. Prices are in US dollars, monthly billing, as listed on each pricing page.

| Tool | Free plan | Solo plan | Team plan | Live collaboration |
| --- | --- | --- | --- | --- |
| [dbdiagram.io](https://dbdiagram.io/pricing) | 10 diagrams, 1 editor, no version history, 14-day changelog | Personal Pro $8/mo: unlimited diagrams, version history, up to 4 invited editors | Team $75/mo for 3 editors, +$5/mo per extra editor | On paid plans |
| [drawSQL](https://drawsql.app/pricing) | Public diagrams only, 15 tables, no exports | Starter $19/mo: 10 private diagrams, 50 tables, version history, exports | Growth $59/mo for up to 5 users; Large $179/mo for up to 25 | Growth and up only |
| [ChartDB](https://chartdb.io/pricing) | 1 user, 2 private diagrams, 10 tables per diagram | Pro $25/mo: 1 user, 100 tables, DBML editor, export | Teams from $59/mo for 3 users, with versioning and AI assistant | Teams only |
| Comodel (today) | Everything, free during beta | — | — | Free |

Annual billing is cheaper everywhere: drawSQL gives 2–3 months free, ChartDB up to 40% off. Every competitor also has a custom enterprise tier with SSO.

## What the market tells us

Competitors make teams pay for working together, and Comodel currently gives that away. That is both the risk and the opening.

- **Collaboration is the paywall.** drawSQL and ChartDB only offer real-time editing on team plans ($59+). Comodel's core feature is what they charge most for.
- **Version history is always paid.** None of the three include it free. Comodel's history plus migration generation is stronger than what they offer.
- **Free plans are capped by count, not features.** Limits are on diagrams (2–10), tables (10–15) or private diagrams, so people hit the wall once they rely on the tool.
- **Viewers are free.** dbdiagram.io lets unlimited people view. Free viewing keeps sharing, and therefore growth, open.
- **Small teams pay $59–75 a month.** That is the price point buyers in this category already accept for 3–5 people.

## Proposed plans for Comodel

One person pays and shares for free with up to 5 others. Guests get the full product through the link, so every share brings in new users without the owner paying per seat.

| Plan | Price (EUR) | Who it's for | What's included | Limits |
| --- | --- | --- | --- | --- |
| Free | €0 | Trying it, students, guests | Join any shared model for free, comments, SQL/DBML import, all exports | 3 private models, 7 days of version history, "Made with Comodel" badge on public links and embeds |
| Pro | €9/mo or €90/yr | The person who owns and shares the models | Everything in Free, unlimited models, full version history, migration generation, password-protected links, no badge, share by link with up to 5 free guests | From the 6th person on, each needs their own Pro |
| Enterprise | Custom | Larger companies | SSO, audit log, invoicing, shared billing | Later, once asked for |

**Why these prices:**

- **It's a proven model.** [dbdiagram.io's Personal Pro](https://dbdiagram.io/pricing) works the same way: $8/mo for one user, with up to 4 invited editors for free. Comodel offers 5 for €9.
- **It's very cheap for small teams.** A team of 6 pays €9/mo in total, against $59–75 for drawSQL, ChartDB or dbdiagram Team. Great for getting adopted, but it leaves money on the table with teams that depend on Comodel daily. Consider €12–15 for Pro.
- **Guests are your next customers.** They use the full product for free, so the 6th person, or a guest who starts their own project, is the natural upgrade.
- **No Team plan at launch.** Bigger teams buy several Pro plans. Add a Team plan with shared billing later, if companies ask for one.

## Leaving the beta

Give beta users at least 30 days' notice and a founder's discount, and never lock them out of their own models. The site already promises notice before paid plans and that models can always be exported, so this keeps that promise.

1. **Announce 30 days ahead**, by email and an in-app banner: the plans, the date, and what happens to their models.
2. **Offer a founding-member deal** to everyone who signed up during the beta, e.g. 50% off Pro for the first year if they upgrade before the launch date.
3. **Never lock existing work.** Models above the Free limit stay viewable, editable by their owner and exportable. Users just can't create new private ones until they upgrade or archive.
4. **Turn on paid plans** on the launch date, with Stripe checkout and yearly billing from day one.
5. **Follow up after 2 weeks** with the users who hit a limit but didn't upgrade, and ask what stopped them.

## Open questions and next steps

The usage data you already have should set the exact limits before anything goes live.

- [ ] How many private models does a typical active beta user have today? This decides whether 3 is the right Free limit.
- [ ] How many people does a typical shared model have? This checks whether 5 free guests is the right limit.
- [ ] Decided: one person pays, up to 5 guests free by link. Still to settle: are the 5 guests per model or across all of the owner's models, and do view-only visitors count toward the 5?
- [ ] Euros or dollars? Researched, proposed answer: both. Show €9 in Europe and $9 elsewhere, set as separate Stripe prices, and say clearly whether VAT is included.
- [ ] Pick a launch date and who owns the announcement email, Stripe setup, and plan limits in the code.
- [ ] Talk to 5–10 active beta teams before launch and test the Team price with them.

## Sources

- [dbdiagram.io pricing](https://dbdiagram.io/pricing)
- [drawSQL pricing](https://drawsql.app/pricing)
- [ChartDB pricing](https://chartdb.io/pricing)
- [Comodel homepage](https://comodel.app), for current beta terms
