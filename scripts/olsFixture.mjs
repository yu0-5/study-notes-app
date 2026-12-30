// Raster content on page 2, between a blank page and a native PDF text page.
export async function olsPdf(page) {
  const jpeg = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1000;
    canvas.height = 1200;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 1000, 1200);
    ctx.fillStyle = '#132448';
    ctx.font = 'bold 55px sans-serif';
    ctx.fillText('OLS 最小二乘估计', 70, 125);
    ctx.font = '36px sans-serif';
    ctx.fillText('选取系数，使残差平方和最小。', 70, 235);
    ctx.font = 'italic 64px Georgia';
    ctx.fillText('β̂ = (Xᵀ X)⁻¹ Xᵀ y', 85, 405);
    ctx.fillStyle = '#c42530';
    ctx.font = '44px KaiTi, serif';
    ctx.fillText('↑ 注意：X 必须列满秩！', 220, 510);
    ctx.fillStyle = '#132448';
    ctx.font = '36px sans-serif';
    for (const [i, cells] of [['符号', '含义'], ['X', '设计矩阵'], ['y', '因变量向量']].entries()) {
      cells.forEach((cell, j) => {
        ctx.strokeRect(80 + j*400, 640 + i*110, 400, 110);
        ctx.fillText(cell, 120 + j*400, 710 + i*110);
      });
    }
    return canvas.toDataURL('image/jpeg', .97).split(',')[1];
  }), 'base64');
  const stream = (s, attrs = '') => '<< /Length ' + s.length + ' ' + attrs + ' >>\nstream\n' + s + '\nendstream';
  const leaf = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 600] ';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R 7 0 R] /Count 3 >>',
    leaf + '/Resources << >> >>',
    leaf + '/Resources << /XObject << /Scan 5 0 R >> >> /Contents 6 0 R >>',
    stream(jpeg.toString('latin1'), '/Type /XObject /Subtype /Image /Width 1000 /Height 1200 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode'),
    stream('q 500 0 0 600 0 0 cm /Scan Do Q'),
    leaf + '/Resources << /Font << /F 8 0 R >> >> /Contents 9 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('BT /F 20 Tf 55 425 Td ($x_i^2=4$) Tj ET'),
  ];
  let data = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = data.length;
    data += (i+1) + ' 0 obj\n' + object + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const size = objects.length + 1;
  const xref = data.length;
  data += 'xref\n0 ' + size + '\n0000000000 65535 f \n' + offsets.join('') +
    'trailer\n<< /Size ' + size + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF';
  return Buffer.from(data, 'latin1');
}

export const scan = {
  blocks: [
    { type:'heading', text:'OLS 最小二乘估计', region:[.06,.05,.65,.12] },
    { type:'text', text:'选取系数，使残差平方和最小。', region:[.06,.16,.67,.21] },
    { type:'formula', text:'\\hat\\beta=(X^T X)^{-1}X^T y', region:[.08,.28,.66,.35] },
    { type:'annotation', text:'注意：X 必须列满秩！', target:2, region:[.21,.39,.73,.44] },
    { type:'table', text:'|符号|含义|\n|---|---|\n|X|设计矩阵|\n|y|因变量向量|', region:[.08,.53,.88,.81] },
  ], uncertain:[],
};

export const fixture = {
  async plan({ evidence: [first] }) {
    const citations = [{ evidenceId:first.evidenceId, quote:first.text }];
    const step = (title, narration, item) => ({ title, narration, board:[{ id:'board', ...item }], citations });
    const latex = scan.blocks[2].text;
    return { title:'OLS 与 $X^T X$', limitations:[],
      segments:[
        step('最小二乘目标', '使残差平方和最小。', { kind:'formula', label:'估计量', latex }),
        step('求解 $\\hat\\beta$', '对 $\\beta$ 求导，令梯度为零。', { kind:'derivation', label:'正规方程', steps:[
          { latex:'X^TX\\hat\\beta=X^Ty', reason:'残差与设计矩阵的列正交' },
          { latex, reason:'列满秩时左乘逆矩阵' },
        ] }),
        step('核对条件', '若设计矩阵列相关，则没有唯一解。', { kind:'highlight', label:'讲义原文', quote:first.text }),
      ], check:{ prompt:'为什么需要列满秩？', criterion:'可逆' } };
  },
  async reply() {
    return { title:'列满秩的意义', narration:'列线性无关保证系数唯一。如果两列相同，增加一个系数并等量减小另一个，预测值不变，系数就不唯一。', board:[{ kind:'note', id:'reply', label:'没有冗余列' }], citations:[] };
  },
  async grade() {
    return { verdict:'needs_practice', feedback:{ title:'再看可逆性', narration:'样本量大不能排除完全共线。',
      board:[{ kind:'note', id:'again', label:'检查列是否线性相关' }], citations:[] },
      nextCheck:{ prompt:'若有两列完全相同，系数唯一吗？', criterion:'不唯一' } };
  },
};
