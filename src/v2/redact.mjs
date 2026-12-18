export function safeText(value,limit=20000){
  const s=String(value??'');
  return s.replace(/(?:sk-[\w-]{12,}|gh[pousr]_\w{15,}|github_pat_\w+|AKIA[A-Z0-9]{16}|Bearer\s+[a-z0-9._-]{10,}|(?:authorization|password|api[_-]?key|token)["']?\s*[:=]\s*[^\s,;]+|-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$))/gi,'[已隐藏]').slice(0,limit);
}
