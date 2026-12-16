import { useT } from '../i18n';
import notices from '../licenses/THIRD-PARTY-NOTICES.txt?raw';
import { version } from '../../package.json';

export function LicenseNotices() {
  const t = useT();
  return (
    <details className="license-notices">
      <summary>{t.about.licenses}</summary>
      <p className="sheetmodal__note">{t.about.notice}</p>
      <p><a href={`https://github.com/2mf-hermes/AiCAD/releases/tag/v${version}`}
        target="_blank" rel="noreferrer">AiCAD {version} · GitHub</a></p>
      <pre tabIndex={0} aria-label={t.about.licenses}>{notices}</pre>
    </details>
  );
}
