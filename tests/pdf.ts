/** A small PDF, made here: on each page its number in large letters, and a coloured square. */
export function pdf(pages: number, more = ''): Buffer {
  const parts = [`<< /Type /Catalog /Pages 2 0 R ${more} >>`, `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  for (let i = 0; i < pages; i++) {
    const drawn = `0.8 0.2 0.2 rg 0 0 200 200 re f 0 g BT /F1 90 Tf 60 500 Td (Page ${i + 1}) Tj ET`
    parts.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${drawn.length} >>\nstream\n${drawn}\nendstream`)
  }
  let file = '%PDF-1.7\n'
  const at = parts.map((part, i) => { const now = file.length; file += `${i + 1} 0 obj\n${part}\nendobj\n`; return now })
  const table = file.length
  file += `xref\n0 ${parts.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer << /Size ${parts.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`
  return Buffer.from(file, 'latin1')
}
