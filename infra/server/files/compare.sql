-- One line for each lasting table: number of records and a fingerprint of all their contents.
SET statement_timeout = 0;
SELECT 'main', count(*), md5(coalesce(string_agg(md5(concat_ws('|', pk, sk, gsi1pk, gsi1sk, gsi2pk, gsi2sk, ttl, rev, data::text)), '' ORDER BY pk COLLATE "C", sk COLLATE "C"), '')) FROM public."kgp-console-prod-main"
UNION ALL SELECT 'telemetry', count(*), md5(coalesce(string_agg(md5(concat_ws('|', pk, sk, gsi1pk, gsi1sk, gsi2pk, gsi2sk, ttl, rev, data::text)), '' ORDER BY pk COLLATE "C", sk COLLATE "C"), '')) FROM public."kgp-console-prod-telemetry"
UNION ALL SELECT 'summaries', count(*), md5(coalesce(string_agg(md5(concat_ws('|', pk, sk, gsi1pk, gsi1sk, gsi2pk, gsi2sk, ttl, rev, data::text)), '' ORDER BY pk COLLATE "C", sk COLLATE "C"), '')) FROM public."kgp-console-prod-summaries"
UNION ALL SELECT 'audit', count(*), md5(coalesce(string_agg(md5(concat_ws('|', pk, sk, gsi1pk, gsi1sk, gsi2pk, gsi2sk, ttl, rev, data::text)), '' ORDER BY pk COLLATE "C", sk COLLATE "C"), '')) FROM public."kgp-console-prod-audit";
