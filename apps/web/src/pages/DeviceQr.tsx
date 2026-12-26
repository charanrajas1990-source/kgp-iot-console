import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import QRCode from 'qrcode';
import { getType, telemetryTopic, type FleetDevice } from '@kgp/shared';
import { Icon } from '../components/Icon.tsx';
import { LogoMark } from '../components/Logo.tsx';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { LoadError, Loading } from './manage/common.tsx';

/**
 * A printable label. The code holds only this console's address for the device page; opening it
 * still needs a sign-in, and the server still checks the person's sites.
 */
export function DeviceQr() {
  const { id = '' } = useParams();
  const { data, error, reload } = useLoad<{ device: FleetDevice }>(`/devices/${encodeURIComponent(id)}`);
  const [svg, setSvg] = useState('');
  const url = `${window.location.origin}/devices/${encodeURIComponent(id)}`;
  useEffect(() => {
    QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, color: { dark: '#000000', light: '#FFFFFF' } })
      .then(setSvg).catch(() => setSvg(''));
  }, [url]);

  if (error) return <LoadError error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const d = data.device;
  return (
    <>
      <Link to={`/devices/${d.id}`} className="back no-print"><Icon name="back" /> {d.name}</Link>
      <div className="page-head no-print">
        <div><h1>{t('qrTitle', { name: d.name })}</h1><p className="lede">{t('qrLede')}</p></div>
        <div className="toolbar"><button className="btn btn-primary" onClick={() => window.print()}><Icon name="printer" /> {t('qrPrint')}</button></div>
      </div>
      <div className="qr-sheet">
        {/* The SVG comes from the QR library from our own URL, not from user text. */}
        <div role="img" aria-label={`QR code for ${url}`} dangerouslySetInnerHTML={{ __html: svg }} />
        <div style={{ display: 'grid', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><LogoMark size={22} /><b style={{ fontFamily: 'var(--font-display)' }}>{t('appName')}</b></div>
          <h2>{d.name}</h2>
          <div>{getType(d.typeKey)?.label} · {d.siteName}</div>
          <div className="mono">{telemetryTopic(d.slug)}</div>
          <div style={{ fontSize: 14.5 }}>{t('qrScanHint')}</div>
        </div>
      </div>
    </>
  );
}
