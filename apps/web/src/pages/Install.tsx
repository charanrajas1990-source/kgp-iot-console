import { useState } from 'react';
import { isInstalled, isIos, useInstallPrompt } from '../lib/install.ts';
import { t } from '../lib/strings.ts';
import { PageHead } from './manage/common.tsx';

function Steps({ text }: { text: string }) {
  return <ol className="steps">{text.split('|').map((s) => <li key={s}>{s}</li>)}</ol>;
}

/** Short "Add to Home Screen" help. iPhone Safari has no install prompt, so it gets written steps. */
export function Install() {
  const { canPrompt, prompt } = useInstallPrompt();
  const [installed] = useState(isInstalled());
  const ios = isIos();
  return (
    <>
      <PageHead title={t('installTitle')} lede={t('installLede')} />
      {installed && <div className="ok-box" role="status" style={{ marginBottom: 16 }}>{t('installDone')}</div>}
      {canPrompt && !installed && <p><button className="btn btn-primary" onClick={() => void prompt()}>{t('installButton')}</button></p>}
      <div className="install-grid">
        <section className="panel" aria-labelledby="in-ios" style={ios ? { order: -1 } : undefined}>
          <div className="panel-head"><h2 id="in-ios">{t('installIphone')}</h2></div>
          <div className="panel-body"><Steps text={t('installIphoneSteps')} /></div>
        </section>
        <section className="panel" aria-labelledby="in-and">
          <div className="panel-head"><h2 id="in-and">{t('installAndroid')}</h2></div>
          <div className="panel-body"><Steps text={t('installAndroidSteps')} /></div>
        </section>
      </div>
      <p className="muted" style={{ marginTop: 16 }}>{t('installPrivacy')}</p>
    </>
  );
}
