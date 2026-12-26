# Monthly cost estimate (AWS)

**An estimate, not a quote.** Prices are approximate list prices in USD as I know them; AWS changes
them and Mumbai (`ap-south-1`) differs a little from US regions. Check with the
[AWS Pricing Calculator](https://calculator.aws/) before relying on it, and watch the first bill.
The monthly budget alarm (default USD 60) warns at 80 % and when the forecast goes over.

## Assumptions

- **50 devices sending every 15 seconds** (the defaults in `OPEN_QUESTIONS.md`): about
  50 × 5,760 × 30 = **8.6 million messages a month**, each under 5 KB.
- Up to 3 people with the console open about 8 hours a day.
- Raw readings kept 90 days; daily summaries, invoices and the audit log kept.
- Every accepted message makes 4 small database writes: duplicate check, the reading, the device's
  latest state, and the live-messages log.

## Estimate

| Service | What is charged | Per month (USD) |
|---|---|---|
| IoT Core | 8.6 M messages (~$1.00 per million) + connection minutes (~$0.17) | ~9 |
| IoT rules | 8.6 M rule runs + 8.6 M Lambda actions (~$0.15 + $0.15 per million) | ~2.6 |
| DynamoDB writes | ~35 M write units (on-demand, ~$0.63–0.75 per million) | ~22–26 |
| DynamoDB reads | rollups, screens, reports | ~1–2 |
| DynamoDB storage + backups | ~7 GB readings, small other tables; point-in-time backup on the small tables | ~2–3 |
| Lambda | ~8.7 M short invocations + the timer Lambda (one minute every minute at 128 MB); partly in the always-free tier | ~2–5 |
| API Gateway | HTTP requests from browsers (< 1 M) + WebSocket messages to open browsers (~3 M) | ~3–4 |
| CloudFront, S3 | inside the always-free tier at this size | ~0 |
| CloudWatch | logs (start/end lines turned off), 13 alarms | ~2 |
| Secrets Manager, SNS, SES, budget | one secret; alarm and alert emails | ~0.5 |
| **Total** | | **about 45–55** (≈ ₹3,800–4,700) |

## What changes it most

- **More devices or faster sending:** IoT Core and DynamoDB writes grow in proportion. 100 devices
  every 15 s is about double; 50 devices every 60 s is about a quarter.
- **Keeping raw readings longer** than 90 days adds storage (about $0.25 per GB-month).
- **Many browsers open all day** adds WebSocket messages (about $1 per million).
- **Not included:** the client's existing IoT things and data transfer from devices (already paid
  today), a custom domain (Route 53 ~$0.50 per hosted zone if used), AWS support plans, GST on the
  AWS bill.

## How to keep it down

- Send every 30 or 60 seconds from devices that change slowly (tanks, bins, weather).
- Shorten raw-reading retention (`RAW_RETENTION_DAYS`); summaries keep the history for charts and bills.
- The live-messages log (7 days) is one write per message; it could be sampled if cost matters more
  than seeing every message.
