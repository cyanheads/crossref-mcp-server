/**
 * @fileoverview The two passes a rendered citation goes through after `/works/{doi}/transform`:
 * `normalizeCitationMarkup`, which turns the markup, MathML, and references of its deposited values
 * into plain text inside BibTeX, RIS, or styled text, and `numberCitations`, which numbers the
 * citations of a numbered style across a call. Bodies are Crossref's own, captured live and
 * shortened only in author lists and fields a case does not read.
 * @module tests/services/crossref/citation-text.test
 */

import { describe, expect, it } from 'vitest';
import type { CitationFormat } from '@/services/crossref/citation-batch.js';
import { normalizeCitationMarkup, numberCitations } from '@/services/crossref/citation-text.js';
import { expectLinearScaling, nestTo, repeatTo, repeatWhole } from '../../helpers/scaling.js';

const text = (citation: string) => normalizeCitationMarkup(citation, 'text');

/** What one BibTeX value reads as, between fields that must come back as they went in. */
function bibtexValue(value: string, field = 'title'): string {
  const head = `@article{Key_2024, ${field}={`;
  const tail =
    '}, ISSN={1402-4896}, url={http://dx.doi.org/10.1/x}, DOI={10.1/x}, year={2024}, month=May }';
  const converted = normalizeCitationMarkup(head + value + tail, 'bibtex');
  expect(converted.slice(0, head.length)).toBe(head);
  expect(converted.slice(-tail.length)).toBe(tail);
  return converted.slice(head.length, -tail.length);
}

/** What one RIS value reads as, between fields that must come back as they went in. */
function risValue(value: string, tag = 'TI'): string {
  const head = `TY  - JOUR\nDO  - 10.1/x\n${tag}  - `;
  const tail = '\nPY  - 2024\nSN  - 1402-4896\nER  - ';
  const converted = normalizeCitationMarkup(head + value + tail, 'ris');
  expect(converted.slice(0, head.length)).toBe(head);
  expect(converted.slice(-tail.length)).toBe(tail);
  return converted.slice(head.length, -tail.length);
}

/** The title of `10.5802/crmath.284` as Crossref writes it, with its quotes as each format has them. */
const crmathTitle = (open: string, close: string) => `A
                    <mml:math xmlns:mml=${open}http://www.w3.org/1998/Math/MathML${close}>
                      <mml:mi>q</mml:mi>
                    </mml:math>
                    -deformation of true-polyanalytic Bargmann transforms when
                    <mml:math xmlns:mml=${open}http://www.w3.org/1998/Math/MathML${close}>
                      <mml:mrow>
                        <mml:msup>
                          <mml:mi>q</mml:mi>
                          <mml:mrow>
                            <mml:mo>-</mml:mo>
                            <mml:mn>1</mml:mn>
                          </mml:mrow>
                        </mml:msup>
                        <mml:mo>&gt;</mml:mo>
                        <mml:mn>1</mml:mn>
                      </mml:mrow>
                    </mml:math>`;

describe('normalizeCitationMarkup on captured citations', () => {
  const cases: Array<[string, CitationFormat, string, string]> = [
    [
      '10.1088/1402-4896/ad48e7',
      'text',
      'Mehra, V., & Semalty, P. D. (2024). First-principles study on the thermophysical properties of NaNO<sub>3</sub> and K-doped NaNO<sub>3</sub>. Physica Scripta, 99(6), 65973. https://doi.org/10.1088/1402-4896/ad48e7',
      'Mehra, V., & Semalty, P. D. (2024). First-principles study on the thermophysical properties of NaNO3 and K-doped NaNO3. Physica Scripta, 99(6), 65973. https://doi.org/10.1088/1402-4896/ad48e7',
    ],
    [
      '10.1088/1402-4896/ad48e7',
      'bibtex',
      '@article{Mehra_2024, title={First-principles study on the thermophysical properties of NaNO<sub>3</sub> and K-doped NaNO<sub>3</sub>}, volume={99}, ISSN={1402-4896}, url={http://dx.doi.org/10.1088/1402-4896/ad48e7}, DOI={10.1088/1402-4896/ad48e7}, number={6}, journal={Physica Scripta}, publisher={IOP Publishing}, author={Mehra, Vidya and Semalty, P D}, year={2024}, month=May, pages={065973} }',
      '@article{Mehra_2024, title={First-principles study on the thermophysical properties of NaNO3 and K-doped NaNO3}, volume={99}, ISSN={1402-4896}, url={http://dx.doi.org/10.1088/1402-4896/ad48e7}, DOI={10.1088/1402-4896/ad48e7}, number={6}, journal={Physica Scripta}, publisher={IOP Publishing}, author={Mehra, Vidya and Semalty, P D}, year={2024}, month=May, pages={065973} }',
    ],
    [
      '10.3322/caac.21133',
      'text',
      'Barton, M. K. (2012). HER2 status reported on Onco\n                    <i>type</i>\n                    DX. CA: A Cancer Journal for Clinicians, 62(2), 71–72. Portico. https://doi.org/10.3322/caac.21133',
      'Barton, M. K. (2012). HER2 status reported on Onco type DX. CA: A Cancer Journal for Clinicians, 62(2), 71–72. Portico. https://doi.org/10.3322/caac.21133',
    ],
    [
      '10.3322/caac.21133',
      'bibtex',
      '@article{Barton_2012, title={HER2 status reported on Onco\n                    <i>type</i>\n                    DX}, volume={62}, ISSN={1542-4863}, url={http://dx.doi.org/10.3322/caac.21133}, DOI={10.3322/caac.21133}, number={2}, journal={CA: A Cancer Journal for Clinicians}, publisher={Wiley}, author={Barton, Mary Kay}, year={2012}, month=Jan, pages={71–72} }',
      '@article{Barton_2012, title={HER2 status reported on Onco type DX}, volume={62}, ISSN={1542-4863}, url={http://dx.doi.org/10.3322/caac.21133}, DOI={10.3322/caac.21133}, number={2}, journal={CA: A Cancer Journal for Clinicians}, publisher={Wiley}, author={Barton, Mary Kay}, year={2012}, month=Jan, pages={71–72} }',
    ],
    [
      '10.3322/caac.21133',
      'ris',
      'TY  - JOUR\nDO  - 10.3322/caac.21133\nUR  - http://dx.doi.org/10.3322/caac.21133\nTI  - HER2 status reported on Onco\n                    <i>type</i>\n                    DX\nT2  - CA: A Cancer Journal for Clinicians\nAU  - Barton, Mary Kay\nPY  - 2012\nDA  - 2012/01/18\nPB  - Wiley\nSP  - 71-72\nIS  - 2\nVL  - 62\nSN  - 0007-9235\nSN  - 1542-4863\nER  - ',
      'TY  - JOUR\nDO  - 10.3322/caac.21133\nUR  - http://dx.doi.org/10.3322/caac.21133\nTI  - HER2 status reported on Onco type DX\nT2  - CA: A Cancer Journal for Clinicians\nAU  - Barton, Mary Kay\nPY  - 2012\nDA  - 2012/01/18\nPB  - Wiley\nSP  - 71-72\nIS  - 2\nVL  - 62\nSN  - 0007-9235\nSN  - 1542-4863\nER  - ',
    ],
    [
      '10.5802/crmath.284',
      'text',
      `El Moize, O., & Mouayn, Z. (2022). ${crmathTitle('“', '”')}. Comptes Rendus. Mathématique, 359(10), 1295–1305. https://doi.org/10.5802/crmath.284`,
      'El Moize, O., & Mouayn, Z. (2022). A q -deformation of true-polyanalytic Bargmann transforms when q^{-1}>1. Comptes Rendus. Mathématique, 359(10), 1295–1305. https://doi.org/10.5802/crmath.284',
    ],
    [
      '10.5802/crmath.284',
      'bibtex',
      `@article{El_Moize_2022, title={${crmathTitle('“', '”')}}, volume={359}, ISSN={1778-3569}, url={http://dx.doi.org/10.5802/crmath.284}, DOI={10.5802/crmath.284}, author={El Moize, Othmane and Mouayn, Zouhaïr}, year={2022}, month=Jan }`,
      '@article{El_Moize_2022, title={A q -deformation of true-polyanalytic Bargmann transforms when q$^{-1}$>1}, volume={359}, ISSN={1778-3569}, url={http://dx.doi.org/10.5802/crmath.284}, DOI={10.5802/crmath.284}, author={El Moize, Othmane and Mouayn, Zouhaïr}, year={2022}, month=Jan }',
    ],
    [
      '10.5802/crmath.284',
      'ris',
      `TY  - JOUR\nDO  - 10.5802/crmath.284\nTI  - ${crmathTitle('"', '"')}\nT2  - Comptes Rendus. Mathématique\nER  - `,
      'TY  - JOUR\nDO  - 10.5802/crmath.284\nTI  - A q -deformation of true-polyanalytic Bargmann transforms when q^{-1}>1\nT2  - Comptes Rendus. Mathématique\nER  - ',
    ],
    [
      '10.1109/eeeic/icpseurope54979.2022.9854741',
      'bibtex',
      '@inproceedings{Javadi_2022, title={A Multi-Temporal Optimal Power Flow Model}, url={http://dx.doi.org/10.1109/eeeic/icpseurope54979.2022.9854741}, DOI={10.1109/eeeic/icpseurope54979.2022.9854741}, booktitle={2022 IEEE Industrial and Commercial Power Systems Europe (EEEIC / I&amp;CPS Europe)}, publisher={IEEE}, year={2022}, month=June, pages={1–6} }',
      String.raw`@inproceedings{Javadi_2022, title={A Multi-Temporal Optimal Power Flow Model}, url={http://dx.doi.org/10.1109/eeeic/icpseurope54979.2022.9854741}, DOI={10.1109/eeeic/icpseurope54979.2022.9854741}, booktitle={2022 IEEE Industrial and Commercial Power Systems Europe (EEEIC / I\&CPS Europe)}, publisher={IEEE}, year={2022}, month=June, pages={1–6} }`,
    ],
    [
      '10.2139/ssrn.5337248',
      'bibtex',
      '@article{Barooah_2025, title={&lt;div&gt;\n India’s Pharmaceutical Innovation Policy:&amp;nbsp;&lt;span&gt;Developing Strategies for Developing Country Needs&lt;/span&gt;\n&lt;/div&gt;}, url={http://dx.doi.org/10.2139/ssrn.5337248}, DOI={10.2139/ssrn.5337248}, publisher={Elsevier BV}, author={Barooah, Swaraj P.}, year={2025} }',
      '@article{Barooah_2025, title={India’s Pharmaceutical Innovation Policy: Developing Strategies for Developing Country Needs}, url={http://dx.doi.org/10.2139/ssrn.5337248}, DOI={10.2139/ssrn.5337248}, publisher={Elsevier BV}, author={Barooah, Swaraj P.}, year={2025} }',
    ],
    [
      '10.2139/ssrn.5337248',
      'text',
      '[1]S. P. Barooah, “&lt;div&gt;\n India’s Pharmaceutical Innovation Policy:&amp;nbsp;&lt;span&gt;Developing Strategies for Developing Country Needs&lt;/span&gt;\n&lt;/div&gt;,” 2025, doi: 10.2139/ssrn.5337248.',
      '[1]S. P. Barooah, “India’s Pharmaceutical Innovation Policy: Developing Strategies for Developing Country Needs,” 2025, doi: 10.2139/ssrn.5337248.',
    ],
    [
      '10.1142/9789812709523_0009',
      'text',
      '[1]Jiao DM. Redesigning\n                    <font>C</font>\n                    <sub>4</sub>\n                    rice. Charting New Pathways to C\n                    <Sub>4</Sub>\n                    Rice 2008:145–62. https://doi.org/10.1142/9789812709523_0009.',
      '[1]Jiao DM. Redesigning C 4 rice. Charting New Pathways to C 4 Rice 2008:145–62. https://doi.org/10.1142/9789812709523_0009.',
    ],
    [
      '10.1016/j.physletb.2012.06.049',
      'text',
      '[1]M. Fukugita and T. T. Yanagida, “<mml:math xmlns:mml=“http://www.w3.org/1998/Math/MathML” altimg=“si1.gif” overflow=“scroll”><mml:msub><mml:mrow><mml:mi>θ</mml:mi></mml:mrow><mml:mrow><mml:mn>13</mml:mn></mml:mrow></mml:msub></mml:math> in neutrino mass matrix with the minimal texture,” Physics Letters B, vol. 716, 2012, doi: 10.1016/j.physletb.2012.06.049.',
      '[1]M. Fukugita and T. T. Yanagida, “θ_{13} in neutrino mass matrix with the minimal texture,” Physics Letters B, vol. 716, 2012, doi: 10.1016/j.physletb.2012.06.049.',
    ],
    [
      '10.1111/aspp.12149',
      'bibtex',
      '@article{Abazov_2014, title={Megabits Versus Wahhabits: <scp>K</scp>azakhstan’s Policy on <scp>I</scp>slamic Content on the Internet}, volume={6}, ISSN={1943-0787}, url={http://dx.doi.org/10.1111/aspp.12149}, DOI={10.1111/aspp.12149}, number={4}, journal={Asian Politics &amp; Policy}, publisher={Wiley}, author={Abazov, Rafis and Alexandrova, Irina}, year={2014}, month=Oct, pages={639–643} }',
      String.raw`@article{Abazov_2014, title={Megabits Versus Wahhabits: Kazakhstan’s Policy on Islamic Content on the Internet}, volume={6}, ISSN={1943-0787}, url={http://dx.doi.org/10.1111/aspp.12149}, DOI={10.1111/aspp.12149}, number={4}, journal={Asian Politics \& Policy}, publisher={Wiley}, author={Abazov, Rafis and Alexandrova, Irina}, year={2014}, month=Oct, pages={639–643} }`,
    ],
    [
      '10.1111/aspp.12149',
      'ris',
      "TY  - JOUR\nDO  - 10.1111/aspp.12149\nUR  - http://dx.doi.org/10.1111/aspp.12149\nTI  - Megabits Versus Wahhabits: <scp>K</scp>azakhstan's Policy on <scp>I</scp>slamic Content on the Internet\nT2  - Asian Politics &amp; Policy\nAU  - Abazov, Rafis\nAU  - Alexandrova, Irina\nPY  - 2014\nDA  - 2014/10\nPB  - Wiley\nSP  - 639-643\nIS  - 4\nVL  - 6\nSN  - 1943-0779\nSN  - 1943-0787\nER  - ",
      "TY  - JOUR\nDO  - 10.1111/aspp.12149\nUR  - http://dx.doi.org/10.1111/aspp.12149\nTI  - Megabits Versus Wahhabits: Kazakhstan's Policy on Islamic Content on the Internet\nT2  - Asian Politics & Policy\nAU  - Abazov, Rafis\nAU  - Alexandrova, Irina\nPY  - 2014\nDA  - 2014/10\nPB  - Wiley\nSP  - 639-643\nIS  - 4\nVL  - 6\nSN  - 1943-0779\nSN  - 1943-0787\nER  - ",
    ],
  ];

  it.each(cases)('%s as %s', (_doi, format, body, expected) => {
    expect(normalizeCitationMarkup(body, format)).toBe(expected);
  });

  /** Nothing to convert: a value is rewritten only for a tag, a reference, or a line break in it. */
  it.each<[string, CitationFormat, string]>([
    [
      'a raw ampersand',
      'bibtex',
      '@book{Mertz_2018, title={Kapitalerträge aus börsennotierten Aktien}, ISBN={9783428553112}, url={http://dx.doi.org/10.3790/978-3-428-55311-2}, DOI={10.3790/978-3-428-55311-2}, publisher={Duncker & Humblot}, author={Mertz, Nicolai Moriz}, year={2018} }',
    ],
    [
      'deposited TeX and a raw percent sign',
      'bibtex',
      String.raw`@article{Hajjami_2024, title={CH3NH3SnI3${'$'}{\mathrm{CH}}_{\mathrm{3}}{\mathrm{NH}}_{\mathrm{3}}{\mathrm{SnI}}_{\mathrm{3}}$: Superior Light Absorption with 31.93% Efficiency}, volume={7}, DOI={10.1002/adts.202400129}, year={2024}, month=June }`,
    ],
    [
      'an equals sign, braces, and scripts outside math mode',
      'bibtex',
      '@article{Haug_2025, title={Does Nucleosynthesis in a New Thermodynamic R_{H_t} = ct Cosmology Solve the Lithium Problem?}, DOI={10.33774/coe-2025-l266q}, year={2025}, month=May }',
    ],
    [
      'a brace and a comma inside a title',
      'bibtex',
      '@article{Hope_1988, title={Multinuclear NMR (125Te{1H}, 13C{1H}, 1H) studies in telluroether ligands}, volume={7}, ISSN={1520-6041}, DOI={10.1021/om00091a015}, year={1988}, month=Jan, pages={78–83} }',
    ],
    [
      'an entry key with a comma and a quote',
      'bibtex',
      '@misc{2025, mixed-methods study”_2025, url={http://dx.doi.org/10.1111/ijal.12730/v2/review2}, DOI={10.1111/ijal.12730/v2/review2}, publisher={Wiley}, year={2025}, month=Feb }',
    ],
    [
      'a value whose closing brace Crossref dropped',
      'bibtex',
      '@misc{, volume={1, ISSN={2642-2271}, url={http://dx.doi.org/10.4018/ijdibe.2020}, DOI={10.4018/ijdibe.2020}, journal={International Journal of Digital Innovation in the Built Environment} }',
    ],
    [
      'a SICI DOI',
      'bibtex',
      '@article{Chen_1998, title={A machine learning approach}, url={http://dx.doi.org/10.1002/(sici)1097-4571(199806)49:8<693::aid-asi4>3.0.co;2-o}, DOI={10.1002/(sici)1097-4571(199806)49:8<693::aid-asi4>3.0.co;2-o}, year={1998} }',
    ],
    [
      'a SICI DOI',
      'text',
      '[1]H. Chen, “A machine learning approach,” vol. 49, no. 8, pp. 693–705, 1998, doi: 10.1002/(sici)1097-4571(199806)49:8<693::aid-asi4>3.0.co;2-o.',
    ],
    [
      'no-break spaces and a raw ampersand',
      'text',
      'WATSON, J.D. & CRICK, F.H.C., “Molecular Structure,” vol.\u00a0171, no.\u00a04356, 1953',
    ],
    ['an inequality', 'text', 'Doe, J. (2024). Survival at p < 0.05 & p > 0.01. Journal, 1(2).'],
    [
      'a blank field and the trailing space of the last tag',
      'ris',
      'TY  - STAND\nDO  - 10.1520/b0224-15\nTI  - Classification of Coppers\nAU  - \nPB  - ASTM International\nER  - ',
    ],
  ])('returns a citation with %s as it came, in %s', (_what, format, body) => {
    expect(normalizeCitationMarkup(body, format)).toBe(body);
  });
});

describe('BibTeX values', () => {
  it('converts every field but the identifiers, and the entry key stays', () => {
    const body =
      '@article{<i>key</i>_2024, address={A &amp; B}, title={<i>T</i>}, volume={<i>1</i>}, rights={http://x.org/?a=1&amp;b=<i>2</i>}, ISBN={<i>9</i>}, ISSN={<i>1</i>}, url={http://dx.doi.org/10.1/<r1:abc>&amp;}, DOI={10.1/<r1:abc>&amp;}, booktitle={<b>C</b>}, publisher={P&amp;Q}, author={Mo&amp;apos;ed, K.}, year={2024}, month=May, pages={<i>3</i>} }';
    expect(normalizeCitationMarkup(body, 'bibtex')).toBe(
      String.raw`@article{<i>key</i>_2024, address={A \& B}, title={T}, volume={1}, rights={http://x.org/?a=1&amp;b=<i>2</i>}, ISBN={<i>9</i>}, ISSN={<i>1</i>}, url={http://dx.doi.org/10.1/<r1:abc>&amp;}, DOI={10.1/<r1:abc>&amp;}, booktitle={C}, publisher={P\&Q}, author={Mo'ed, K.}, year={2024}, month=May, pages={3} }`,
    );
  });

  /** The dropped brace leaves a DOI inside what a brace-matching reader takes for the volume. */
  it('ends a value at the next field when its closing brace is missing', () => {
    expect(
      normalizeCitationMarkup(
        '@misc{, volume={<i>1</i>, url={http://dx.doi.org/10.1/<r1:abc>}, DOI={10.1/<r1:abc>}, journal={A <i>B</i>} }',
        'bibtex',
      ),
    ).toBe(
      '@misc{, volume={1, url={http://dx.doi.org/10.1/<r1:abc>}, DOI={10.1/<r1:abc>}, journal={A B} }',
    );
  });

  it('converts the last value of an entry, with or without a month before the end', () => {
    expect(normalizeCitationMarkup('@book{k, title={<i>A</i>} }', 'bibtex')).toBe(
      '@book{k, title={A} }',
    );
    expect(normalizeCitationMarkup('@book{k, year={<i>1</i>}, month=May }', 'bibtex')).toBe(
      '@book{k, year={1}, month=May }',
    );
  });

  it.each([
    [
      'an @ in a wrapped title',
      'at\n   Home (SYNERGIC@Home): a trial',
      'at Home (SYNERGIC@Home): a trial',
    ],
    ['a comma and an unknown name', '<i>x</i>}, b={y', 'x}, b={y'],
    ['the word month in a title', 'One <i>year</i>, month=5 on', 'One year, month=5 on'],
    [
      'TeX with braces and a reference',
      String.raw`The $A(\textit{p},\textit{q})$ algebras in $L(2,\textit{q}),\textit{q}&gt;2$`,
      String.raw`The $A(\textit{p},\textit{q})$ algebras in $L(2,\textit{q}),\textit{q}>2$`,
    ],
    [
      'an escaped tag with a curled attribute',
      '&lt;h1 style=“font-size: 40px;margin-top: 0;”&gt;Наукові нотатки&lt;/h1&gt;',
      'Наукові нотатки',
    ],
  ])('reads %s as part of the value', (_what, raw, expected) => {
    expect(bibtexValue(raw)).toBe(expected);
  });

  it.each([
    ['Co<sup>2+</sup> and Na<sup>+</sup>', 'Co$^{2+}$ and Na$^+$'],
    ['O<sub>2</sub>', 'O2'],
    ['<sup>1</sup><sup>2</sup>X', '$^1$$^2$X'],
  ])('puts the scripts of %s in math mode', (raw, expected) => {
    expect(bibtexValue(raw)).toBe(expected);
  });

  /** Formulas whose scripts pair, nest past two levels, or sit on an astral letter. */
  it.each([
    ['<msubsup><mi>K</mi><mi>s</mi><mn>0</mn></msubsup>', 'K$_s^0$'],
    [
      '<msup><mi>e</mi><msup><mi>x</mi><msup><mi>y</mi><msup><mi>z</mi><mn>2</mn></msup></msup></msup></msup>',
      'e$^{x^{y^{z^2}}}$',
    ],
    ['<msub><mi>a</mi><mi>𝑝</mi></msub><mi>b</mi>', 'a$_𝑝$b'],
    ['<mmultiscripts><mi>Si</mi><mprescripts/><none/><mn>33</mn></mmultiscripts>', '$^{33}$Si'],
  ])('writes the formula %s as %s', (inner, expected) => {
    expect(bibtexValue(`<math>${inner}</math>`)).toBe(expected);
  });

  it('leaves deposited scripts alone beside its own', () => {
    expect(bibtexValue('TP53_HUMAN ^1H of Co<sup>2+</sup>')).toBe('TP53_HUMAN ^1H of Co$^{2+}$');
    expect(bibtexValue('a&lowbar;b&#94;c&amp;#95;d')).toBe('a_b^c_d');
  });

  it('adds no delimiters where deposited TeX is already in math mode', () => {
    expect(bibtexValue('$m<sup>2</sup>$ and $$n<sup>3</sup>$$ but k<sup>4</sup>')).toBe(
      '$m^2$ and $$n^3$$ but k$^4$',
    );
    expect(bibtexValue(String.raw`\$5 per m<sup>2</sup>, \$6`)).toBe(
      String.raw`\$5 per m$^2$, \$6`,
    );
    expect(bibtexValue('US$5 per m<sup>2</sup>')).toBe('US$5 per m$^2$');
  });

  it.each([
    ['a &amp; b', String.raw`a \& b`],
    [String.raw`a \&amp; b`, String.raw`a \& b`],
    [String.raw`a \\&amp; b`, String.raw`a \\\& b`],
    ['A & B <i>C</i>', String.raw`A \& B C`],
    ['Sci. &amp;Eng;', String.raw`Sci. \&Eng;`],
    [String.raw`Almedia, Dr. Vivian RD\&amp;apos;`, String.raw`Almedia, Dr. Vivian RD\'`],
  ])('escapes the ampersand of a converted value once: %s', (raw, expected) => {
    expect(bibtexValue(raw)).toBe(expected);
  });

  it('keeps the text of a value the conversion would unbalance', () => {
    expect(bibtexValue('x &#123; <i>y</i>')).toBe('x &#123; <i>y</i>');
    expect(bibtexValue('x &#125;&#123; y')).toBe('x &#125;&#123; y');
    const loneBrace = '<math><msup><mi>x</mi><mo>{</mo></msup></math>';
    expect(bibtexValue(loneBrace)).toBe(loneBrace);
    expect(bibtexValue('x &#123;y&#125; <i>z</i>')).toBe('x {y} z');
  });

  it('converts a value whose braces the deposit left unbalanced', () => {
    expect(bibtexValue('x { <i>y</i> &amp; z')).toBe(String.raw`x { y \& z`);
  });
});

describe('RIS values', () => {
  it('converts every field but the type, identifiers, and dates', () => {
    const fields = (value: string, ids: string) =>
      `TY  - ${ids}\nDO  - ${ids}\nUR  - ${ids}\nTI  - ${value}\nT2  - ${value}\nAU  - ${value}\nPY  - ${ids}\nDA  - ${ids}\nPB  - ${value}\nSP  - ${value}\nIS  - ${value}\nVL  - ${value}\nSN  - ${ids}\nER  - `;
    expect(normalizeCitationMarkup(fields('<i>a</i> &amp; b', '<i>1</i>&amp;'), 'ris')).toBe(
      fields('a & b', '<i>1</i>&amp;'),
    );
  });

  it.each([
    ['Belonogova, Ol&amp;apos;ga V.', "Belonogova, Ol'ga V."],
    ['Co<sup>2+</sup> R&amp;D', 'Co^{2+} R&D'],
    ['NMR\nSpectroscopy', 'NMR Spectroscopy'],
    ['two\r\nlines\n\n  and a gap', 'two lines and a gap'],
  ])('reads %j as %j', (raw, expected) => {
    expect(risValue(raw)).toBe(expected);
  });

  it('keeps the line endings between fields', () => {
    expect(
      normalizeCitationMarkup('TY  - JOUR\r\nTI  - A\r\n  <i>B</i>\r\nPY  - 2024\r\nER  - ', 'ris'),
    ).toBe('TY  - JOUR\r\nTI  - A B\r\nPY  - 2024\r\nER  - ');
  });
});

describe('styled text', () => {
  it.each([
    '10.1130/0091-7613(1990)018<r1:abc>2.3.co;2',
    '10.1002/(sici)1097-4571(199806)49:8<693::aid-asi4>3.0.co;2-o',
    '10.1000/a&amp;b&lt;i&gt;_x',
  ])('keeps the DOI %s beside a converted title', (doi) => {
    for (const link of [`https://doi.org/${doi}`, `doi: ${doi}.`, `DOI : ${doi}`]) {
      expect(text(`Doe, J. (2024). On <i>E. coli</i>. Journal, 1(2). ${link}`)).toBe(
        `Doe, J. (2024). On E. coli. Journal, 1(2). ${link}`,
      );
    }
  });

  it('converts the tag around a DOI in a title', () => {
    expect(text('Doe, J. <i>Correction to: 10.1089/dna.2017.3790</i>. Journal.')).toBe(
      'Doe, J. Correction to: 10.1089/dna.2017.3790. Journal.',
    );
    expect(
      text('Doe, J. See <a href=“https://doi.org/10.1/x y”>it</a> <i>now</i>. 10.1234/x'),
    ).toBe('Doe, J. See <a href="https://doi.org/10.1/x y">it</a> now. 10.1234/x');
  });

  /** Title-casing styles: `modern-language-association` and `chicago-author-date`. */
  it.each([
    [
      'Journal of Cerebral Blood Flow &Amp; Metabolism, edited by , vol. 1',
      'Journal of Cerebral Blood Flow & Metabolism, edited by , vol. 1',
    ],
    [
      'in\n                    <Scp>BALB</Scp>\n                    /c Mice.” Allergy',
      'in BALB /c Mice.” Allergy',
    ],
    [
      '“1. Introduction &Amp;Ndash; Why Investigate Zinc?”',
      '“1. Introduction – Why Investigate Zinc?”',
    ],
    ['“单个LiCoO&lt;Sub&gt;2&lt;/Sub&gt;纳米粒子.” Acta', '“单个LiCoO2纳米粒子.” Acta'],
    [
      '2026. &Lt;Div&gt;\n Justice in&Amp;Nbsp;&Lt;Span&gt;Climate Change&amp;Nbsp;&Lt;/Span&gt;&Lt;Span&gt;within?&Lt;/Span&gt;\n&Lt;/Div&gt; https://doi.org/10.2139/ssrn.7481438.',
      '2026. Justice in Climate Change within? https://doi.org/10.2139/ssrn.7481438.',
    ],
    [
      '“Quantization in the <Mml:Math Altimg=“Si1.Gif”><Mml:Mi Mathvariant=“Double-Struck”>C</Mml:Mi><Mml:Mi Mathvariant=“Double-Struck”>P</Mml:Mi><Mml:Mo Stretchy=“False”>(</Mml:Mo><Mml:Mn>1</Mml:Mn><Mml:Mo Stretchy=“False”>)</Mml:Mo></Mml:Math> Nonlinear σ-Model.”',
      '“Quantization in the ℂℙ(1) Nonlinear σ-Model.”',
    ],
  ])('reads markup a style re-cased: %j', (raw, expected) => {
    expect(text(raw)).toBe(expected);
  });

  /**
   * A title-casing style capitalizes the letter after every tag, so where a small-caps tag stands
   * inside a word that letter is the style's. Each of the first ten is a title of a captured
   * `modern-language-association` citation, named by its DOI.
   */
  it.each([
    [
      '10.1111/aspp.12149',
      '“Megabits versus Wahhabits: <Scp>K</Scp>Azakhstan’s Policy on <Scp>I</Scp>Slamic Content on the Internet.” Asian Politics &Amp; Policy, edited by , vol. 6',
      '“Megabits versus Wahhabits: Kazakhstan’s Policy on Islamic Content on the Internet.” Asian Politics & Policy, edited by , vol. 6',
    ],
    [
      '10.1525/aa.1950.52.3.02a00030',
      '“G<Scp>Rowth of</Scp> C<Scp>Lass</Scp> D<Scp>Istinctions and</Scp> P<Scp>Olitical</Scp> A<Scp>Uthority</Scp> A<Scp>Mong the</Scp> S<Scp>Kagit</Scp> I<Scp>Ndians</Scp>.”',
      '“Growth of Class Distinctions and Political Authority Among the Skagit Indians.”',
    ],
    [
      '10.1111/j.1530-0277.2011.01691.x',
      '“<Scp>I</Scp>N <Scp>M</Scp>Emory of <Scp>D</Scp>Ora <Scp>B</Scp>. “<Scp>D</Scp>Ody” <Scp>G</Scp>Oldstein, <Scp>M.D.</Scp> 1922–2011.”',
      '“In Memory of Dora B. “Dody” Goldstein, M.D. 1922–2011.”',
    ],
    [
      '10.1111/j.1475-4967.2012.00522.x',
      '“C<Scp>Ontaining</Scp> I<Scp>Ran</Scp>: W<Scp>Hat</Scp> D<Scp>Oes</Scp> I<Scp>T</Scp> M<Scp>Ean</Scp>?”',
      '“Containing Iran: What Does It Mean?”',
    ],
    [
      '10.5621/sciefictstud.40.2.0263',
      'Gibson’s &Lt;Em&gt;B&Lt;Span Class=“Small-Caps”&Gt;Igend&lt;/Span&gt; T&lt;Span Class=“Small-Caps”&Gt;Rilogy&lt;/Span&gt;&Lt;/Em&gt;” Science',
      'Gibson’s Bigend Trilogy” Science',
    ],
    [
      '10.1002/jhbs.21549',
      '“THE PROFESSORS: <Scp>E</Scp>DWARD <Scp>T</Scp>OLMAN’S ROLE IN THE <Scp>C</Scp>ALIFORNIA OATH.”',
      '“THE PROFESSORS: EDWARD TOLMAN’S ROLE IN THE CALIFORNIA OATH.”',
    ],
    [
      '10.1002/ptr.6186',
      '“Suppression of Influenza<Scp>B</Scp>Virus Replication by Sakuranetin.”',
      '“Suppression of Influenza B Virus Replication by Sakuranetin.”',
    ],
    [
      '10.1111/socf.12068',
      '“<Scp>NGO</Scp>S, <Scp>IO</Scp>S, and the <Scp>ICC</Scp>: Diagnosing and Framing Darfur.”',
      '“NGOs, IOs, and the ICC: Diagnosing and Framing Darfur.”',
    ],
    [
      '10.1002/eji.201344146',
      '“Impaired Phosphorylation of <Scp>LAT</Scp> and <Scp>PLC</Scp>Γ1 Following <Scp>T</Scp>‐Cell Stimulation.”',
      '“Impaired Phosphorylation of LAT and PLCγ1 Following T‐Cell Stimulation.”',
    ],
    [
      '10.1002/eji.201242740',
      '“Small Molecule Inhibitors of <Scp>ROR</Scp>Γt: Targeting <Scp>T</Scp>H17 Cells and Other Applications.”',
      '“Small Molecule Inhibitors of RORγt: Targeting Th17 Cells and Other Applications.”',
    ],
    // The capital that opens a new word was the deposit's, and both letters after it are theirs.
    ['a new word', 'Culebro D<Scp>C</Scp>Emetery', 'Culebro D Cemetery'],
    ['accents', '<Scp>L</Scp>Éon, <Scp>L</Scp>E\u0301on', 'Léon, Le\u0301on'],
    ['symbols', 'CYP3<Scp>A</Scp>4 and <Scp>CD</Scp>4', 'CYP3A4 and CD4'],
    ['another element', '<I>G</I>Od and <Span>B</Span>Meson', 'G Od and B Meson'],
    ['styled-content', '<Styled-Content Style=“Fixed-Case”>G</Styled-Content>Od', 'God'],
  ])('lowers the capital a style put inside a word: %s', (_what, raw, expected) => {
    expect(text(raw)).toBe(expected);
  });

  /** Nothing says a style re-cased these, so every capital is the deposit's. */
  it.each([
    [
      'McFague, S. (2013). Falling in Love with <scp>G</scp>od and the World. The Ecumenical Review',
      'McFague, S. (2013). Falling in Love with God and the World. The Ecumenical Review',
    ],
    [
      'Doe, J. <scp>M</scp>cConst, <scp>D</scp>NA, <scp>T</scp>HOMAS, <scp>D</scp>R. J',
      'Doe, J. McConst, DNA, THOMAS, DR. J',
    ],
    ['Doe, J. Culebro D<scp>C</scp>emetery. J', 'Doe, J. Culebro D Cemetery. J'],
    ['Doe, J. <scp>SMITH</scp>S and <scp>TIR</scp>Δ. J', 'Doe, J. SMITH S and TIR Δ. J'],
    ['DOE, J. <SCP>K</SCP>AZAKHSTAN AND <SCP>I</SCP>N. J', 'DOE, J. KAZAKHSTAN AND IN. J'],
    ['DOE, J. HEPATITIS<SCP>C</SCP>VIRUS. J', 'DOE, J. HEPATITIS C VIRUS. J'],
  ])('keeps the capitals of a title no style re-cased: %j', (raw, expected) => {
    expect(text(raw)).toBe(expected);
  });

  it.each([
    ['&Gt; &Lt; &AMP; &Quot; &APOS;', `> < & " '`],
    ['&Amp;Prime; &Amp;hArr; &amp;HArr;', '′ ⇔ ⇔'],
    // As deposited, where nothing says a style re-cased them.
    ['&Prime; &amp;Prime; &Eacute;cole &Delta;G', '″ ″ École ΔG'],
    ['&Amp;Eacute;tude &amp;eacute;tude', 'Étude étude'],
    ['Nucl. Sci. &Eng; &amp;Eng;', 'Nucl. Sci. &Eng; &Eng;'],
  ])('reads the references %j as %j', (raw, expected) => {
    expect(text(raw)).toBe(expected);
  });

  const formula = '<math><mi>q</mi></math>';

  it.each([
    [`A. Doe, “${formula} in ${formula},” J. X`, 'A. Doe, “q in q,” J. X'],
    [`Doe, A. On ${formula}. J. X`, 'Doe, A. On q. J. X'],
    [`Doe, A. 《${formula}》。J. X`, 'Doe, A. 《q》。J. X'],
    [`Doe, A. On ${formula}: a review. J. X`, 'Doe, A. On q: a review. J. X'],
    [`Doe, A. On ${formula}<xref/>; more`, 'Doe, A. On q; more'],
    ['“&lt;p&gt;&amp;nbsp;On X&amp;nbsp;&lt;/p&gt;&lt;br&gt;,” J. X', '“On X,” J. X'],
    ['“On climate change&amp;#160;,” J. X', '“On climate change,” J. X'],
    ['“&amp;nbsp;On climate change,” J. X', '“On climate change,” J. X'],
  ])('leaves no space inside the punctuation around a title: %j', (raw, expected) => {
    expect(text(raw)).toBe(expected);
  });

  /** The other side of the rule: a space, or its absence, that belongs to the title. */
  it.each([
    [`<b>A</b> ${formula}-deformation of ${formula} .5`, 'A q -deformation of q .5'],
    ['Leaders’&amp;nbsp;&lt;span&gt;opinions&lt;/span&gt;', 'Leaders’ opinions'],
    ['the “red flag”&amp;nbsp;<i>law</i>', 'the “red flag” law'],
    ['Le titre&amp;nbsp;: «&amp;nbsp;Où&amp;nbsp;?&amp;nbsp;»', 'Le titre : « Où ? »'],
    ['x<sup><i>1</i>.5</sup>', 'x^{1.5}'],
    ['<math><mo>(</mo><mi>a</mi><mo>)</mo><mo>.</mo></math>', '(a).'],
  ])('keeps the spacing of the title itself: %j', (raw, expected) => {
    expect(text(raw)).toBe(expected);
  });

  /** `10.2967/jnumed.111.095257`, `10.1002/mrc.4535`: the space is the style's, not the script's. */
  it.each([
    ['Doe, J. (2011). <sup>18</sup>F-FDG PET. J', 'Doe, J. (2011). ^{18}F-FDG PET. J'],
    ['Doe, J. (2011).\n  <sup>18</sup>\n  F-FDG PET. J', 'Doe, J. (2011). ^{18} F-FDG PET. J'],
    ['Doe J (2011) \n  <sup>18</sup>\n  F-FDG PET. J', 'Doe J (2011) ^{18} F-FDG PET. J'],
    ['DOE, J. et al. &lt;sup&gt;1&lt;/sup&gt;H NMR. J', 'DOE, J. et al. ^1H NMR. J'],
    ['Doe, J., 2011a. <Sup>14</Sup>C Dating. J', 'Doe, J., 2011a. ^{14}C Dating. J'],
  ])('keeps the space before a title that opens with a script: %j', (raw, expected) => {
    expect(text(raw)).toBe(expected);
  });

  it('drops the full stop a style adds after a title that ends a sentence', () => {
    expect(text('Doe, A. A new <i>Rosa sp.</i>. J. X')).toBe('Doe, A. A new Rosa sp. J. X');
    expect(text('Doe, A. <i>Why?</i>. J. X')).toBe('Doe, A. Why? J. X');
    expect(text('Doe, A. <i>Why</i>... J. X')).toBe('Doe, A. Why... J. X');
  });

  it('leaves text that looks like its own marks alone', () => {
    expect(text('Doe, A. <i>B</i> 1\uFDD07\uFDD1. 10.1234/x')).toBe(
      'Doe, A. B 1\uFDD07\uFDD1. 10.1234/x',
    );
  });
});

describe('numberCitations', () => {
  /** Works Crossref was read for, whose titles their citations do not open with. */
  const read = (citations: readonly string[]) =>
    citations.map(() => ['On the subject of the work']);

  /** Crossref's own labels: every citation of a call arrives as number 1. */
  it.each<[string, string[], string[]]>([
    [
      'ieee',
      ['[1]M. R. Mehra, S. S.', '[1]C. R. Harris et al.'],
      ['[1] M. R. Mehra, S. S.', '[2] C. R. Harris et al.'],
    ],
    ['nature', ['1.Mehra, M. R.', '1.Harris, C. R.'], ['1. Mehra, M. R.', '2. Harris, C. R.']],
    ['the-lancet', ['1Mehra MR.', '1Harris CR.'], ['1 Mehra MR.', '2 Harris CR.']],
    [
      'the-lancet, particle',
      ['1van der Berg A.', '1龙 亿涛.'],
      ['1 van der Berg A.', '2 龙 亿涛.'],
    ],
    ['the-lancet, short names', ['1O’Brien P.', '1D’Angelo R.'], ['1 O’Brien P.', '2 D’Angelo R.']],
    [
      'royal-society-of-chemistry',
      ['1M. R. Mehra', '1C. R. Harris'],
      ['1 M. R. Mehra', '2 C. R. Harris'],
    ],
    ['bmj', ['1 Mehra MR.', '1 Harris CR.'], ['1 Mehra MR.', '2 Harris CR.']],
    [
      'american-chemical-society',
      ['(1) Mehra, M. R.', '(1) Harris, C. R.'],
      ['(1) Mehra, M. R.', '(2) Harris, C. R.'],
    ],
    [
      'chemical-and-pharmaceutical-bulletin',
      ['1)WATSON J. D.', '1)CRICK F.'],
      ['1) WATSON J. D.', '2) CRICK F.'],
    ],
    [
      'mediterranean-journal-of-chemistry',
      ['1- J. D. WATSON', '1- F. CRICK'],
      ['1- J. D. WATSON', '2- F. CRICK'],
    ],
    [
      'law-citation-manual',
      ['〔1〕J. D. WATSON、', '〔1〕F. CRICK、'],
      ['〔1〕 J. D. WATSON、', '〔2〕 F. CRICK、'],
    ],
    [
      'jurnal-sains-farmasi-dan-klinis',
      ['[1]. WATSON JD', '[1]. CRICK F'],
      ['[1]. WATSON JD', '[2]. CRICK F'],
    ],
  ])('numbers the label of %s', (_style, citations, expected) => {
    expect(numberCitations(citations, read(citations))).toEqual({
      citations: expected,
      numbering: 'set',
    });
  });

  /**
   * Citations of works with no author, as the styles print them: `10.1016/s0167-6881(98)80009-8`
   * ("1H NMR") and `10.2514/micoat73` ("1st International…"), beside a work with one.
   */
  it.each<[string, string[], string[]]>([
    [
      'nature',
      [
        '1.1H NMR. Solid State NMR of Polymers',
        '1.WATSON, J. D.',
        '1.1st International Conference',
      ],
      [
        '1. 1H NMR. Solid State NMR of Polymers',
        '2. WATSON, J. D.',
        '3. 1st International Conference',
      ],
    ],
    [
      'the-lancet',
      ['1WATSON JD, CRICK FHC.', '1, editor. 1H NMR. Solid State NMR'],
      ['1 WATSON JD, CRICK FHC.', '2 , editor. 1H NMR. Solid State NMR'],
    ],
    [
      'the-lancet, no author in any',
      ['1, editor. 1H NMR.', '1, editor. 1st International Conference'],
      ['1 , editor. 1H NMR.', '2 , editor. 1st International Conference'],
    ],
    [
      'royal-society-of-chemistry',
      ['1, Ed., Solid State NMR of Polymers', '1M. R. Mehra, The Lancet'],
      ['1 , Ed., Solid State NMR of Polymers', '2 M. R. Mehra, The Lancet'],
    ],
    [
      'american-medical-association',
      ['1., ed. 1H NMR.', '1.Mehra MR.'],
      ['1. , ed. 1H NMR.', '2. Mehra MR.'],
    ],
    [
      'one that opens with a digit',
      ['1Mehra MR.', '12019 guideline.'],
      ['1 Mehra MR.', '2 2019 guideline.'],
    ],
    ['one spaced by the markup pass', ['1Mehra MR.', '1 E. coli.'], ['1 Mehra MR.', '2 E. coli.']],
    [
      'a clear label beside a digit word',
      ['1A new drug', '1Mehra MR'],
      ['1 A new drug', '2 Mehra MR'],
    ],
  ])('numbers %s when a work has no author', (_style, citations, expected) => {
    expect(numberCitations(citations, read(citations))).toEqual({
      citations: expected,
      numbering: 'set',
    });
  });

  /** Read beside titles they do not open with, so only the citations themselves can settle it. */
  it.each<[string, string[]]>([
    ['a single citation', ['[1]M. R. Mehra']],
    ['no citation', []],
    ['an unnumbered style', ['Mehra, M. R. (2020).', 'Harris, C. R. (2020).']],
    ['one citation without the label', ['[1]M. R. Mehra', 'Harris, C. R.']],
    ['two labels', ['[1]M. R. Mehra', '1.Harris']],
    ['BibTeX', ['@article{A, year={1}}', '@article{B, year={1}}']],
    ['RIS', ['TY  - JOUR\nER  - ', 'TY  - JOUR\nER  - ']],
  ])('leaves %s as it came', (_what, citations) => {
    expect(numberCitations(citations, read(citations))).toEqual({ citations, numbering: 'none' });
  });

  it.each<[string, string[]]>([
    ['titles opening with 1H', ['1H NMR, 1998', '1H-NMR Spectra, 2011']],
    ['titles opening with 1st', ['1st International', '1st Workshop']],
    [
      'titles opening with other digit words',
      ['1D materials', '1α,25-Dihydroxyvitamin D3', '1q21.1 deletion', '1st Workshop'],
    ],
    ['titles opening with a longer number', ['1000 Genomes', '1000 Genomes']],
    ['titles opening with a number and a word', ['1 Introduction', '1000 Genomes']],
    ['titles opening with a decimal', ['1.5 T MRI', '1.5 T MRI']],
    ['titles opening with a locant', ['1,3-Butadiene', '1,2-Dichloroethane']],
  ])('leaves %s as they came', (_what, citations) => {
    // What opens each of these, where a label could, is its title.
    const titles = citations.map((citation) => [citation]);
    expect(numberCitations(citations, titles)).toEqual({ citations, numbering: 'none' });
  });

  /** `din-1505-2` and `iso690-full-note-en` open a work without names with its bare title. */
  it.each<[string, string[], (string[] | undefined)[]]>([
    [
      '10.1016/j.pharma.2011.07.001',
      ['1er semestre 2011. In: (ed.) Annales', '1er semestre 2012. In: (ed.) Annales'],
      [['1er semestre 2011'], ['1er semestre 2012']],
    ],
    [
      '10.2478/9788367405256',
      ['1ST INTERNATIONAL CONFERENCE ON CHEMICAL', '1ST INTERNATIONAL CONFERENCE ON GEOGRAPHY'],
      [['1ST INTERNATIONAL CONFERENCE ON CHEMICAL'], ['1ST INTERNATIONAL CONFERENCE ON GEOGRAPHY']],
    ],
    [
      '10.1016/s0065-2881(08)60234-5',
      ['1. Introduction. In: (ed.) The Biology', '1. Chapter One (477). In: (ed.) Sibawayh'],
      [['1. Introduction'], ['1. Chapter One (477)']],
    ],
    [
      'a re-cased title with markup, the other work not read',
      ['1. The Role Of ^{18}F. In: (ed.) J', '1. Introduction. In: (ed.) J'],
      [['1. The role of <sup>18</sup>F'], undefined],
    ],
    [
      'an original title, and a fused ring in brackets',
      ['[1]Benzothieno[3,2-b]thiophene. In: J', '[1]苯并噻吩并. In: J'],
      [['[1]Benzothieno[3,2-b]thiophene'], ['Benzothiophene', '[1]苯并噻吩并']],
    ],
  ])('leaves citations that open with their own title: %s', (_doi, citations, titles) => {
    expect(numberCitations(citations, titles)).toEqual({ citations, numbering: 'none' });
  });

  /** Dates open a citation in some unnumbered styles, and no title there says so. */
  it('leaves citations that open with a year', () => {
    const citations = ['1998. Smith, J. On X.', '1987. Doe, J. On Y.'];
    for (const titles of [[['On X'], ['On Y']], []]) {
      expect(numberCitations(citations, titles)).toEqual({ citations, numbering: 'none' });
    }
  });

  it.each<[string, string[], (string[] | undefined)[], string[]]>([
    [
      'nature, titles that open with a number of their own',
      ['1.1. Introduction. The Biology', '1.1st International Conference', '1.11 rules. J'],
      [['1. Introduction'], ['1st International Conference'], ['11 rules']],
      ['1. 1. Introduction. The Biology', '2. 1st International Conference', '3. 11 rules. J'],
    ],
    [
      'the-lancet, titles alone',
      ['11H NMR. Solid State', '11.5 T MRI. J'],
      [['1H NMR'], ['1.5 T MRI']],
      ['1 1H NMR. Solid State', '2 1.5 T MRI. J'],
    ],
    [
      'works without a title',
      ['1.Mehra MR.', '1.Harris CR.'],
      [[], []],
      ['1. Mehra MR.', '2. Harris CR.'],
    ],
    [
      'one work read, which settles it',
      ['1Mehra MR.', '1Harris CR.'],
      [['Hydroxychloroquine'], undefined],
      ['1 Mehra MR.', '2 Harris CR.'],
    ],
    [
      'a title that is a 1 and says nothing',
      ['1. Smith J. 1. J', '1. Doe J. 11. J'],
      [['1'], ['11']],
      ['1. Smith J. 1. J', '2. Doe J. 11. J'],
    ],
  ])(
    'numbers a style whose label stands before the title: %s',
    (_what, citations, titles, expected) => {
      expect(numberCitations(citations, titles)).toEqual({ citations: expected, numbering: 'set' });
    },
  );

  it.each<[string, string[], string[] | undefined]>([
    ['[1]', ['[1]M. R. Mehra', '[1]C. R. Harris'], ['[1] M. R. Mehra', '[2] C. R. Harris']],
    ['[1].', ['[1]. WATSON JD', '[1]. CRICK F'], ['[1]. WATSON JD', '[2]. CRICK F']],
    ['〔1〕', ['〔1〕J. D. WATSON', '〔1〕F. CRICK'], ['〔1〕 J. D. WATSON', '〔2〕 F. CRICK']],
    ['(1)', ['(1) Mehra, M. R.', '(1) Harris'], ['(1) Mehra, M. R.', '(2) Harris']],
    ['1.', ['1.Mehra, M. R.', '1.Harris, C. R.'], undefined],
    ['1)', ['1)WATSON J. D.', '1)CRICK F.'], undefined],
    ['1-', ['1- J. D. WATSON', '1- F. CRICK'], undefined],
    ['1 ', ['1 Mehra MR.', '1 Harris CR.'], undefined],
    ['1', ['1Mehra MR.', '1Harris CR.'], undefined],
  ])('without titles, numbers only a label no title takes: %s', (_label, citations, expected) => {
    expect(numberCitations(citations, [undefined, undefined])).toEqual(
      expected ? { citations: expected, numbering: 'set' } : { citations, numbering: 'undecided' },
    );
  });

  it('numbers past nine, and only the label', () => {
    const bodies = Array.from({ length: 25 }, () => '[1]A. B, vol. 1, [1]');
    const { citations } = numberCitations(bodies, read(bodies));
    expect(citations[9]).toBe('[10] A. B, vol. 1, [1]');
    expect(citations[24]).toBe('[25] A. B, vol. 1, [1]');
  });

  it('reads the label before markup once that is converted', () => {
    const converted = ['1<i>Escherichia coli</i> K-12.', '1Mehra MR.'].map(text);
    expect(numberCitations(converted, read(converted)).citations).toEqual([
      '1 Escherichia coli K-12.',
      '2 Mehra MR.',
    ]);
  });
});

/** Every pass reads text as long as the upstream sends it, so each one is linear in it. */
describe('scaling', () => {
  const breaks: Array<[string, (size: number) => string]> = [
    ['one long line ending in a break', (size) => `${repeatTo('§1 x', size - 2)}\ny`],
    ['line breaks throughout', (size) => repeatTo('ab \r\n', size)],
  ];

  it.each<[string, (size: number) => string]>([
    ...breaks,
    ['tags', (size) => repeatWhole('<i>a.</i>. ', size)],
    ['tags never finished', (size) => `${repeatTo('<a b=“c ', size - 1)}\n`],
    ['escaped tags', (size) => repeatWhole('“&lt;p&gt;a&lt;/p&gt;. ', size)],
    ['escaped tags never finished', (size) => `${repeatTo('&amp;lt;a b', size - 1)}\n`],
    ['references', (size) => repeatWhole('&Amp;Nbsp;. ', size)],
    // Capped where `html-entities.test.ts` caps the decoder's own run, which every format reads.
    [
      'runs of escaped ampersands',
      (size) => repeatWhole(`&${'amp;'.repeat(Math.min(size, 80_000) / 4 - 1)}\n`, size),
    ],
    ['DOIs', (size) => repeatWhole('10.1234/a<b>c\n', size)],
    ['words a style re-cased', (size) => repeatWhole('<Scp>G</Scp>Od A<Scp>B', size)],
    ['one capital before a run of tags', (size) => `A<Scp>B${repeatWhole('</Scp>', size - 8)}c`],
    ['small-caps openers side by side', (size) => `A${repeatWhole('<Scp>', size - 2)}B`],
    ['plurals a style re-cased', (size) => repeatWhole('<Scp>AB</Scp>S ', size)],
  ])('text: %s', { timeout: 0 }, (_shape, make) => {
    expectLinearScaling(make, text);
  });

  it.each<[string, (size: number) => string]>([
    ...breaks,
    ['fields', (size) => repeatWhole('<i>a</i>}, title={', size)],
    ['a comma before a long gap', (size) => `<i>a</i>,${' '.repeat(size - 11)}\n`],
    ['braces', (size) => nestTo('{', '\n', '}', size)],
    ['dollar signs', (size) => `${'$'.repeat(size - 1)}\n`],
    ['scripts side by side', (size) => repeatWhole('<sup>12</sup>x', size)],
    [
      'scripts nested',
      (size) => `<math>${nestTo('<msup><mi>x</mi>', '<mn>2</mn>', '</msup>', size - 13)}</math>`,
    ],
  ])('bibtex: %s', { timeout: 0 }, (_shape, make) => {
    expectLinearScaling(make, (input) =>
      normalizeCitationMarkup(`@article{k, title={${input}} }`, 'bibtex'),
    );
  });

  it.each<[string, (size: number) => string]>([
    ...breaks,
    ['fields', (size) => repeatWhole('<i>a</i>\nAU  - ', size)],
  ])('ris: %s', { timeout: 0 }, (_shape, make) => {
    expectLinearScaling(make, (input) =>
      normalizeCitationMarkup(`TY  - JOUR\nTI  - ${input}\nER  - `, 'ris'),
    );
  });

  it.each(breaks)('numbering: %s', { timeout: 0 }, (_shape, make) => {
    expectLinearScaling(make, (input) =>
      numberCitations([`1.${input}`, `1.${input}`], [[input], [`<i>${input}</i>`]]),
    );
  });
});
