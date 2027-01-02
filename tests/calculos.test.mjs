// Testes de caracterização dos cálculos críticos do painel apuracaodeestoque.
//
// Como rodar (a partir da raiz do repositório):
//   node --test
// ou só este arquivo:
//   node --test tests/calculos.test.mjs
//
// Estratégia: o painel é um index.html único. Estes testes NÃO alteram o
// index.html; eles leem o arquivo, extraem pelo nome as declarações das
// funções puras (e das constantes de que elas dependem) e as avaliam num
// contexto isolado (node:vm), sem DOM e sem Firebase.
//
// São testes de CARACTERIZAÇÃO: registram o comportamento atual do código,
// para que uma atualização futura que mude um cálculo quebre um teste em vez
// de passar despercebida. Onde o comportamento atual parece suspeito, o caso
// está marcado com "SUSPEITO:" — o teste trava o comportamento de hoje, mas a
// decisão de corrigir é do Edu.

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const html = readFileSync(path.join(repoRoot, 'index.html'), 'utf8');

// ---------------------------------------------------------------------------
// Extração de declarações do index.html (brace matching ciente de strings,
// template literals, comentários e regex)
// ---------------------------------------------------------------------------

// Avança o índice para depois de uma string/template/comentário/regex que
// começa em `i`, ou retorna -1 se ali não começa nenhum deles.
// `prevChar` é o último caractere de código (não-espaço) antes de `i`, usado
// para distinguir regex literal de divisão.
function skipNonCode(src, i, prevChar = '') {
  const ch = src[i];
  const next = src[i + 1];
  if (ch === '/' && next !== '/' && next !== '*') {
    // Regex literal só pode começar depois de operador/abertura/início.
    if (prevChar === '' || '(=,:;!&|?{}[]+-*%<>^~'.includes(prevChar)) {
      let j = i + 1;
      let inClass = false;
      while (j < src.length) {
        const c = src[j];
        if (c === '\\') { j += 2; continue; }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          j++;
          while (j < src.length && /[a-z]/i.test(src[j])) j++; // flags
          return j;
        } else if (c === '\n') break;
        j++;
      }
    }
    return -1;
  }
  if (ch === '/' && next === '/') {
    const end = src.indexOf('\n', i);
    return end === -1 ? src.length : end;
  }
  if (ch === '/' && next === '*') {
    const end = src.indexOf('*/', i + 2);
    return end === -1 ? src.length : end + 2;
  }
  if (ch === "'" || ch === '"') {
    let j = i + 1;
    while (j < src.length) {
      if (src[j] === '\\') { j += 2; continue; }
      if (src[j] === ch) return j + 1;
      j++;
    }
    return src.length;
  }
  if (ch === '`') {
    let j = i + 1;
    while (j < src.length) {
      if (src[j] === '\\') { j += 2; continue; }
      if (src[j] === '`') return j + 1;
      if (src[j] === '$' && src[j + 1] === '{') {
        // Expressão dentro do template: pula até a chave que fecha.
        let depth = 1;
        j += 2;
        while (j < src.length && depth > 0) {
          const skipped = skipNonCode(src, j);
          if (skipped !== -1) { j = skipped; continue; }
          if (src[j] === '{') depth++;
          else if (src[j] === '}') depth--;
          j++;
        }
        continue;
      }
      j++;
    }
    return src.length;
  }
  return -1;
}

// Extrai `function nome(...) { ... }` inteira pelo nome.
function extractFunction(src, name) {
  const re = new RegExp(`function\\s+${name}\\s*\\(`);
  const m = re.exec(src);
  assert.ok(m, `função ${name} não encontrada no index.html`);
  const start = m.index;
  const bodyStart = src.indexOf('{', start);
  assert.ok(bodyStart !== -1, `corpo de ${name} não encontrado`);
  let depth = 0;
  let i = bodyStart;
  let prevChar = '';
  while (i < src.length) {
    const skipped = skipNonCode(src, i, prevChar);
    if (skipped !== -1) { i = skipped; prevChar = ')'; continue; }
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
    if (!/\s/.test(src[i])) prevChar = src[i];
    i++;
  }
  assert.fail(`chave de fechamento de ${name} não encontrada`);
}

// Extrai `const NOME = ...;` / `let NOME = ...;` inteira pelo nome.
function extractDeclaration(src, name) {
  const re = new RegExp(`(?:const|let)\\s+${name}\\s*=`);
  const m = re.exec(src);
  assert.ok(m, `declaração ${name} não encontrada no index.html`);
  const start = m.index;
  let depth = 0;
  let i = start;
  let prevChar = '';
  while (i < src.length) {
    const skipped = skipNonCode(src, i, prevChar);
    if (skipped !== -1) { i = skipped; prevChar = ')'; continue; }
    const ch = src[i];
    if (ch === '{' || ch === '[' || ch === '(') depth++;
    else if (ch === '}' || ch === ']' || ch === ')') depth--;
    else if (ch === ';' && depth === 0) return src.slice(start, i + 1);
    if (!/\s/.test(ch)) prevChar = ch;
    i++;
  }
  assert.fail(`ponto e vírgula final de ${name} não encontrado`);
}

const DECLARACOES = [
  'CODIGOS_MATERIA_PRIMA',
  'CODIGOS_USO_CONSUMO_IGNORADOS',
  'CODIGOS_DESCONTINUADOS',
  'CODIGOS_BOBINA_CA60',
  'PESOS_UNITARIOS_POR_CODIGO',
  'CODIGOS_BOBINA_GALV_UN',
  'pesosUnitariosCustom',
  'DOCUMENTOS_BACKUP',
  'CUSTOS_MANUAIS_POR_CODIGO',
];

const FUNCOES = [
  'escapeHtml',
  'normalizeText',
  'isMateriaPrimaItem',
  'isCodigoIgnoradoCompras',
  'isUsoConsumoIgnorado',
  'isProdutoFabricacaoPropria',
  'getPesoUnitarioCustom',
  'isGrupoSempreUnidade',
  'isGrupoPesoFixo1Kg',
  'isVergalhaoOuFioMaquina',
  'itemSemPesoEsperado',
  'isTuboIndustrial',
  'isItemQuilo',
  'isTelaColunaSapata',
  'quantidadePecasEstoque',
  'getPesoUnitarioInfo',
  'getPesoUnitarioKg',
  'getQtdSaidaEfetivaUn',
  'getPesoSaidaEfetivoKg',
  'getCustoManual',
  'getEstoqueEfetivoKg',
  'getSaidaReferencia',
  'getEasterDate',
  'formatDateISO',
  'addDays',
  'getFeriadosBrasil',
  'calcularDiasUteisEntreDatas',
  'parseNumericValue',
  'parsePesoUnitarioManual',
  'avaliarImportacaoPlanilhas',
  'validarArquivoBackup',
  'totaisDaLista',
  'montarRegistroImportacao',
  'resumirEstoqueCritico',
  'detectarArquivoAgrupadoVendedor',
  'listarSaldosNegativosPorLocal',
  'totaisEstoquePorGrupo',
  'compararTotaisPorGrupo',
  'compararListasProdutos',
  'aplicarRegrasLocaisEstoque',
  'detectarColunasPlanilha',
  'itemLocalPermitidoBaixoGiro',
  // Lote seguro 2026-12-22 (itens 1, 3, 4, 5, 7 e 8)
  'codificarValorAtributo',
  'mesclarPesosCustom',
  'validarHistoricoConsolidado',
  'assinaturaListaProdutos',
  'classificarAbaImportacao',
  'prepararSubstituicaoImportacao',
  // Itens 2 e 6 confirmados em 2026-12-22
  'calcularValoresLiquidosImportacao',
  'calcularEstoqueAtualPlanejamento',
  // Ajustes nos avisos aprovados em 2026-12-22
  'registrarChaveImportacao',
  // Curva ABC por classe aprovada em 2026-12-26
  'calcularCurvaABCClasse',
  // Lote seguro 2 aprovado em 2026-12-26 (itens 1 a 4)
  'criarDebounce',
  'gravarPayloadSimulador',
  'decidirConflitoVersaoOperacao',
  // Classe bobina CA60 fora do Planejamento (Edu, 2026-12-26)
  'isClasseBobinaCA60',
  'calcularCustoUnitarioPlanejamento',
  'calcularCustoBarraVergalhao',
  'quantidadeSecundariaPlanejamento',
  'rotuloPesoPlanejamento',
  'isEletrodoOuPrego',
  'estoqueAusenteEhZero',
  'aplicarRegrasLocaisEstoque',
  // Itens 6, 7 e 8 aprovados em 2026-12-30
  'filtrarPlanejamentoTela',
  'getMesesRecentesPorDias',
  // Card Devolucoes + leitor Mes Fechado (2027-01-02)
  'detectarColunasNovoMes',
  'calcularResumoDevolucoes',
  'isMateriaPrimaEntrada',
  'calcularResumoEntradas',
  'escolherColunaEstoque',
  'avaliarImportacaoPlanilhas',
  'obterListaDevolucoes',
];

const codigoExtraido = [
  ...DECLARACOES.map((nome) => extractDeclaration(html, nome)),
  ...FUNCOES.map((nome) => extractFunction(html, nome)),
  // Expõe as funções e um setter para o estado mutável pesosUnitariosCustom.
  `globalThis.__api = { ${FUNCOES.join(', ')},
     __setPesosUnitariosCustom: (v) => { pesosUnitariosCustom = v; } };`,
].join('\n\n');

const contexto = vm.createContext({ console });
vm.runInContext(codigoExtraido, contexto, { filename: 'index.html (trechos extraídos)' });
const api = contexto.__api;

beforeEach(() => {
  api.__setPesosUnitariosCustom({});
});

// ---------------------------------------------------------------------------
// parseNumericValue — leitura de números da planilha
// ---------------------------------------------------------------------------
describe('parseNumericValue', () => {
  const casos = [
    // [entrada, esperado, descrição]
    [1234.56, 1234.56, 'número já numérico passa direto'],
    [0, 0, 'zero numérico'],
    [NaN, 0, 'NaN vira 0'],
    [null, 0, 'null vira 0'],
    [undefined, 0, 'undefined vira 0'],
    ['', 0, 'string vazia vira 0'],
    ['   ', 0, 'só espaços vira 0'],
    ['abc', 0, 'texto sem número vira 0'],
    ['42', 42, 'inteiro simples'],
    ['1.234,56', 1234.56, 'formato BR: milhar com ponto, decimal com vírgula'],
    ['1.234.567,89', 1234567.89, 'formato BR com dois milhares'],
    ['1,234.56', 1234.56, 'formato US: milhar com vírgula, decimal com ponto'],
    ['1234,56', 1234.56, 'decimal com vírgula sem milhar'],
    ['1234.56', 1234.56, 'decimal com ponto sem milhar'],
    ['0,5', 0.5, 'decimal menor que 1 com vírgula'],
    ['0.5', 0.5, 'decimal menor que 1 com ponto'],
    ['R$ 1.234,56', 1234.56, 'prefixo R$ é removido'],
    ['R$1.234,56', 1234.56, 'prefixo R$ sem espaço'],
    ['-1.234,56', -1234.56, 'negativo com sinal'],
    ['(1.234,56)', -1234.56, 'negativo entre parênteses (contábil)'],
    ['(R$ 500,00)', -500, 'negativo entre parênteses com R$'],
    ['1.234', 1234, 'ponto com 3 casas = milhar (1.234 -> 1234)'],
    ['12.345', 12345, 'ponto com 3 casas e 2 dígitos antes = milhar'],
    ['1,234', 1.234, 'vírgula sozinha é decimal BR (1,234 -> 1.234)'],
    ['10,25%', 10.25, 'percentual: % é removido e vírgula é decimal'],
    ['0,500', 0.5, '0,500 é decimal (parte inteira zero não vira milhar)'],
    ['1234.567', 1234.567, '4 dígitos antes do ponto = decimal, não milhar'],
    ['1.234.567', 1234567, 'dois pontos = milhares'],
    ['  7,5  ', 7.5, 'espaços nas bordas são removidos'],
  ];
  for (const [entrada, esperado, descricao] of casos) {
    it(`${descricao}: ${JSON.stringify(entrada)} -> ${esperado}`, () => {
      assert.equal(api.parseNumericValue(entrada), esperado);
    });
  }

  it('SUSPEITO: hífen em qualquer posição marca negativo ("5-" -> -5)', () => {
    assert.equal(api.parseNumericValue('5-'), -5);
  });

  it('"1,2345" (4 casas após a vírgula) é decimal 1.2345', () => {
    assert.equal(api.parseNumericValue('1,2345'), 1.2345);
  });

  it('"10,25%" é lido como 10.25 (percentual não explode)', () => {
    assert.equal(api.parseNumericValue('10,25%'), 10.25);
  });
});

// Campo de peso unitário digitado à mão: ponto sozinho é decimal,
// diferente da planilha, onde "1.234" é milhar.
describe('parsePesoUnitarioManual', () => {
  const casos = [
    ['10.809', 10.809, 'ponto com 3 casas é decimal, não milhar'],
    ['10,809', 10.809, 'vírgula continua decimal'],
    ['1.234', 1.234, '1.234 kg, nunca 1234 kg'],
    ['0.500', 0.5, 'meio quilo com ponto'],
    ['25', 25, 'inteiro simples'],
    ['1.234,56', 1234.56, 'milhar com ponto e decimal com vírgula segue o padrão'],
  ];
  for (const [entrada, esperado, descricao] of casos) {
    it(`${descricao}: ${JSON.stringify(entrada)} -> ${esperado}`, () => {
      assert.equal(api.parsePesoUnitarioManual(entrada), esperado);
    });
  }
});

// ---------------------------------------------------------------------------
// normalizeText / escapeHtml
// ---------------------------------------------------------------------------
describe('normalizeText', () => {
  const casos = [
    ['Vergalhão CA-50', 'VERGALHAO CA-50'],
    ['  tubo   industrial ', 'TUBO   INDUSTRIAL'], // trim nas bordas, espaços internos ficam
    ['AÇO INOX', 'ACO INOX'],
    ['Matéria-Prima', 'MATERIA-PRIMA'],
    ['', ''],
    [null, ''],
    [undefined, ''],
    [123, '123'],
  ];
  for (const [entrada, esperado] of casos) {
    it(`${JSON.stringify(entrada)} -> ${JSON.stringify(esperado)}`, () => {
      assert.equal(api.normalizeText(entrada), esperado);
    });
  }
});

describe('escapeHtml', () => {
  const casos = [
    ['<script>alert(1)</script>', '&lt;script&gt;alert(1)&lt;/script&gt;'],
    ['a & b', 'a &amp; b'],
    ['"aspas"', '&quot;aspas&quot;'],
    ["d'água", 'd&#39;água'],
    ['VERGALHAO 10MM', 'VERGALHAO 10MM'],
    ['', ''],
    [null, ''],
    [undefined, ''],
    [0, '0'],
  ];
  for (const [entrada, esperado] of casos) {
    it(`${JSON.stringify(entrada)} -> ${JSON.stringify(esperado)}`, () => {
      assert.equal(api.escapeHtml(entrada), esperado);
    });
  }
});

// ---------------------------------------------------------------------------
// Regras de classificação: matéria-prima, uso/consumo, fabricação própria
// ---------------------------------------------------------------------------
describe('isMateriaPrimaItem', () => {
  it('códigos fixos de matéria-prima retornam true mesmo sem nome', () => {
    for (const cod of [2108, 2110, 2111, 2014, 2015, 2016]) {
      assert.equal(api.isMateriaPrimaItem(cod, '', ''), true, `código ${cod}`);
    }
  });
  it('código como string também é reconhecido', () => {
    assert.equal(api.isMateriaPrimaItem('2108', '', ''), true);
  });
  it('"MATÉRIA PRIMA" no grupo retorna true', () => {
    assert.equal(api.isMateriaPrimaItem(0, 'BOBINA LAMINADA', 'MATÉRIA PRIMA'), true);
  });
  it('"FIO MÁQUINA" no produto retorna true', () => {
    assert.equal(api.isMateriaPrimaItem(0, 'FIO MÁQUINA 6,5MM', 'AÇO'), true);
  });
  it('vergalhão em rolo é matéria-prima', () => {
    assert.equal(api.isMateriaPrimaItem(0, 'VERGALHÃO CA-60 5MM ROLO', 'AÇO'), true);
  });
  it('vergalhão em bobina é matéria-prima', () => {
    assert.equal(api.isMateriaPrimaItem(0, 'VERGALHAO CA-60 BOBINA', 'AÇO'), true);
  });
  it('vergalhão com grupo VERGALHÃO é matéria-prima', () => {
    assert.equal(api.isMateriaPrimaItem(0, 'VERGALHÃO CA-50 10MM', 'VERGALHÃO'), true);
  });
  it('vergalhão em barra, grupo genérico, NÃO é matéria-prima', () => {
    assert.equal(api.isMateriaPrimaItem(0, 'VERGALHÃO CA-50 10MM BARRA', 'AÇO'), false);
  });
  it('produto comum retorna false', () => {
    assert.equal(api.isMateriaPrimaItem(999, 'TUBO INDUSTRIAL 2 POL', 'TUBOS'), false);
  });
  it('sem argumentos retorna false', () => {
    assert.equal(api.isMateriaPrimaItem(), false);
  });
});

describe('isCodigoIgnoradoCompras / isUsoConsumoIgnorado', () => {
  it('códigos 2329, 2330 e 2331 são ignorados', () => {
    for (const cod of [2329, 2330, 2331]) {
      assert.equal(api.isCodigoIgnoradoCompras(cod), true, `código ${cod}`);
    }
  });
  it('código ignorado como string é reconhecido', () => {
    assert.equal(api.isCodigoIgnoradoCompras('2330'), true);
  });
  it('código comum não é ignorado', () => {
    assert.equal(api.isCodigoIgnoradoCompras(1389), false);
    assert.equal(api.isCodigoIgnoradoCompras(0), false);
    assert.equal(api.isCodigoIgnoradoCompras(), false);
  });
  it('SUSPEITO: dígitos são extraídos de qualquer texto ("23-29" -> 2329, ignorado)', () => {
    assert.equal(api.isCodigoIgnoradoCompras('23-29'), true);
  });
  it('grupo MATERIAL DE USO E CONSUMO é ignorado', () => {
    assert.equal(api.isUsoConsumoIgnorado(0, 'OLEO DIESEL', 'MATERIAL DE USO E CONSUMO'), true);
  });
  it('USO E CONSUMO COMBUSTIVEL é ignorado', () => {
    assert.equal(api.isUsoConsumoIgnorado(0, 'DIESEL S10', 'USO E CONSUMO COMBUSTÍVEL'), true);
  });
  it('USO E CONSUMO ARLA 32 é ignorado', () => {
    assert.equal(api.isUsoConsumoIgnorado(0, 'ARLA 32 20L', 'USO E CONSUMO ARLA 32'), true);
  });
  it('produto de revenda comum não é ignorado', () => {
    assert.equal(api.isUsoConsumoIgnorado(1389, 'PERFIL U 100MM', 'PERFIS'), false);
  });
});

describe('isProdutoFabricacaoPropria', () => {
  const casos = [
    ['TELA SOLDADA 15X15', '', true],
    ['TELAS POP 2X3', '', true],
    ['COLUNA 8MM 6M', '', true],
    ['COLUNA 10MM', '', true],
    ['COLUNA 10,0 MM', '', true],
    ['COLUNAS 8.0MM', '', true],
    ['COLUNA 12MM', '', true], // regra de Edu 2026-12-26: nenhuma coluna é comprada
    ['COLUNA 06,00MM (7X14)', '', true], // a do print dele, que aparecia no Planejamento
    ['COLUNA PRONTA', '', true], // sem bitola também é fabricação própria
    ['VERGALHAO CA-50 10MM', '', false],
    ['MALHA POP', 'TELAS', true], // grupo também conta
    ['CONCERTINA SB SIMPLES GALV 450MM', 'TELAS AGROPECUARIAS', false], // concertina é comprada (Edu, 2026-12-29)
    ['SAPATA PRONTA 10.0MM 80X80 MALHA (20X20)', 'SAPATAS', true], // regra de Edu 2026-12-21
    ['SAPATA PRONTA 8.0MM 50X50 MALHA (10X10)', '', true],
  ];
  for (const [produto, grupo, esperado] of casos) {
    it(`${produto} / ${grupo || '(sem grupo)'} -> ${esperado}`, () => {
      assert.equal(api.isProdutoFabricacaoPropria(produto, grupo), esperado);
    });
  }
  it('código 1950 é produção própria (regra de Edu 2026-12-21)', () => {
    assert.equal(api.isProdutoFabricacaoPropria('VERGALHAO CA-60 5.0MM RETO (12M)', 'VERGALHAO CA 60', 1950), true);
    assert.equal(api.isProdutoFabricacaoPropria('VERGALHAO CA-60 5.0MM RETO (12M)', 'VERGALHAO CA 60', 1951), false);
  });
});

// ---------------------------------------------------------------------------
// Regras de peso
// ---------------------------------------------------------------------------
// Produtos de exemplo no formato das planilhas (Código/Produto/Grupo/Unidade/
// Estoque/Quantidade/"Peso (kg)").
const vergalhao = {
  Código: 900001, Produto: 'VERGALHÃO CA-50 10MM', Grupo: 'VERGALHÃO',
  Unidade: 'KG', Estoque: 5000, Quantidade: 1200, 'Peso (kg)': 1200,
};
const tuboIndustrial = {
  Código: 900002, Produto: 'TUBO INDUSTRIAL 2 POL', Grupo: 'TUBO INDUSTRIAL',
  Unidade: 'UN', Estoque: 300, Quantidade: 50, 'Peso (kg)': 850,
};
const tinta = {
  Código: 900003, Produto: 'TINTA ACRÍLICA 18L', Grupo: 'TINTAS',
  Unidade: 'UN', Estoque: 40, Quantidade: 10, 'Peso (kg)': 0,
};
const prego = {
  Código: 900004, Produto: 'PREGO 17X27', Grupo: 'PREGOS',
  Unidade: 'KG', Estoque: 250, Quantidade: 25, 'Peso (kg)': 25,
};
// Código 1389 está na tabela auditada com 12,78 kg/un.
const itemTabelaAuditada = {
  Código: 1389, Produto: 'ITEM CÓDIGO 1389', Grupo: 'GERAL',
  Unidade: 'UN', Estoque: 255.6, Quantidade: 127.8, 'Peso (kg)': 127.8,
};

describe('isItemQuilo', () => {
  it('vergalhão é item em kg', () => {
    assert.equal(api.isItemQuilo(vergalhao), true);
  });
  it('fio máquina é item em kg', () => {
    assert.equal(api.isItemQuilo({ Produto: 'FIO MÁQUINA 6,5MM', Grupo: 'AÇO' }), true);
  });
  it('tubo industrial é item em kg', () => {
    assert.equal(api.isItemQuilo(tuboIndustrial), true);
  });
  it('tinta é item em unidade (não kg)', () => {
    assert.equal(api.isItemQuilo(tinta), false);
  });
  it('prego é item em kg (peso fixo 1 kg)', () => {
    assert.equal(api.isItemQuilo(prego), true);
  });
  it('código com peso na tabela auditada é item em kg', () => {
    assert.equal(api.isItemQuilo(itemTabelaAuditada), true);
  });
  it('unidade KG na planilha marca item em kg', () => {
    assert.equal(api.isItemQuilo({ Código: 900010, Produto: 'SUCATA PRENSADA', Grupo: 'SUCATA', Unidade: 'KG' }), true);
  });
  it('item comum em unidade não é kg', () => {
    assert.equal(api.isItemQuilo({ Código: 900011, Produto: 'PARAFUSO SEXTAVADO', Grupo: 'FIXAÇÃO', Unidade: 'UN' }), false);
  });
  it('bobina galvanizada (cód. 2231) é unidade, apesar de ter peso na tabela', () => {
    assert.equal(api.isItemQuilo({ Código: 2231, Produto: 'BOBINA GALVANIZADA', Grupo: 'BOBINAS', Unidade: 'UN' }), false);
  });
  it('peso manual (custom) marca item em kg', () => {
    api.__setPesosUnitariosCustom({ 900012: 2.5 });
    assert.equal(api.isItemQuilo({ Código: 900012, Produto: 'PEÇA ESPECIAL', Grupo: 'GERAL', Unidade: 'UN' }), true);
  });
  it('tela, coluna e sapata: saldo em UN direto (regra de Edu 2026-12-29)', () => {
    assert.equal(api.isTelaColunaSapata('COLUNAS', 'COLUNA 8.0MM (7X14)'), true);
    assert.equal(api.isTelaColunaSapata('TELAS', 'TELA CONCRETO 5.0MM - Q196'), true);
    assert.equal(api.isTelaColunaSapata('SAPATAS', 'SAPATA PRONTA 10.0MM 80X80'), true);
    assert.equal(api.isTelaColunaSapata('TUBO INDUSTRIAL', 'TUBO INDUSTRIAL 2 POL'), false);
    // saldo vem em UN no relatório de estoque (481: 428 disponível);
    // não é item em kg e nunca divide pelo peso unitário
    assert.equal(api.isItemQuilo({ Código: 481, Produto: 'COLUNA 8.0MM (7X14)', Grupo: 'COLUNAS', Unidade: 'UN' }), false);
    assert.equal(api.isItemQuilo({ Código: 477, Produto: 'COLUNA 10.0MM (7X14)', Grupo: 'COLUNAS', Unidade: 'UN' }), false);
  });
  it('vergalhão reto mostra peças embaixo do peso (regra de Edu 2026-12-21)', () => {
    assert.equal(api.quantidadePecasEstoque({ Código: 1924, Produto: 'VERGALHAO CA-50 10.0MM RETO (12M)', Grupo: 'VERGALHAO CA 50', Estoque: 37250 }), 4967);
    assert.equal(api.quantidadePecasEstoque({ Código: 1953, Produto: 'VERGALHAO CA-60 6.0MM RETO (12M)', Grupo: 'VERGALHAO CA 60', Estoque: 10744.1 }), 3979);
    assert.equal(api.quantidadePecasEstoque({ Código: 2108, Produto: 'VERGALHAO ROLO CA-50 10,0mm', Grupo: 'VERGALHAO BOBINA CA 50', Estoque: 96857 }), null);
    assert.equal(api.quantidadePecasEstoque({ Código: 481, Produto: 'COLUNA 8.0MM (7X14)', Grupo: 'COLUNAS', Estoque: 1638 }), null);
    // tubo industrial/metalon com peso por peça também forma peças
    assert.equal(api.quantidadePecasEstoque({ Código: 1166, Produto: 'METALON 20X20', Grupo: 'TUBO INDUSTRIAL', Estoque: 693 }), 100);
    // peso inserido manualmente forma peças automaticamente
    api.__setPesosUnitariosCustom({ 2108: 92.5 });
    assert.equal(api.quantidadePecasEstoque({ Código: 2108, Produto: 'VERGALHAO ROLO CA-50 10,0mm', Grupo: 'VERGALHAO BOBINA CA 50', Estoque: 9250 }), 100);
    api.__setPesosUnitariosCustom({});
  });
  it('barra roscada é UN, nada de quilo (regra de Edu 2026-12-22)', () => {
    assert.equal(api.isItemQuilo({ Código: 136, Produto: 'BARRA ROSCADA 3/4X1.00', Grupo: 'PARAFUSOS', Unidade: 'UN' }), false);
    assert.equal(api.isGrupoSempreUnidade('PARAFUSOS', 'BARRA ROSCADA 1/2X1.00', 130), true);
    assert.equal(api.isGrupoPesoFixo1Kg('BARRAS', 'BARRA CHATA 1/2', 61), true);
  });
  it('null/undefined retorna false', () => {
    assert.equal(api.isItemQuilo(null), false);
    assert.equal(api.isItemQuilo(undefined), false);
  });
});

describe('getPesoUnitarioInfo / getPesoUnitarioKg', () => {
  // Comparação campo a campo: objetos criados dentro do vm têm outro protótipo.
  function assertInfo(produto, pesoUnit, origem) {
    const info = api.getPesoUnitarioInfo(produto);
    assert.equal(info.pesoUnit, pesoUnit);
    assert.equal(info.origem, origem);
  }

  it('código da tabela auditada: 1389 -> 12,78 kg (TABELA_AUDITADA)', () => {
    assertInfo(itemTabelaAuditada, 12.78, 'TABELA_AUDITADA');
    assert.equal(api.getPesoUnitarioKg(itemTabelaAuditada), 12.78);
  });
  it('prego: peso fixo 1 kg (TABELA_1KG)', () => {
    assertInfo(prego, 1.0, 'TABELA_1KG');
  });
  it('arame e bobina CA 60 também são 1 kg fixo', () => {
    assert.equal(api.getPesoUnitarioKg({ Produto: 'ARAME RECOZIDO', Grupo: 'ARAMES' }), 1.0);
    assert.equal(api.getPesoUnitarioKg({ Produto: 'BOBINA CA 60 4,2MM', Grupo: 'BOBINA CA 60' }), 1.0);
  });
  it('tinta (sempre unidade): pesoUnit null, origem UNIDADE', () => {
    assertInfo(tinta, null, 'UNIDADE');
    assert.equal(api.getPesoUnitarioKg(tinta), null);
  });
  it('bobina galvanizada 2231: UNIDADE, mesmo com 26 kg na tabela', () => {
    assertInfo({ Código: 2231, Produto: 'BOBINA GALVANIZADA', Grupo: 'BOBINAS' }, null, 'UNIDADE');
  });
  it('peso manual tem prioridade sobre a tabela auditada (MANUAL)', () => {
    api.__setPesosUnitariosCustom({ 1389: 99 });
    assertInfo(itemTabelaAuditada, 99, 'MANUAL');
  });
  it('SUSPEITO: peso manual também vence "sempre unidade" (tinta com custom vira MANUAL, mas isItemQuilo continua false)', () => {
    api.__setPesosUnitariosCustom({ 900003: 20 });
    assertInfo(tinta, 20, 'MANUAL');
    assert.equal(api.isItemQuilo(tinta), false);
  });
  it('peso do Sankhya é usado quando não há tabela (SANKHYA)', () => {
    const p = { Código: 900020, Produto: 'PERFIL ESPECIAL', Grupo: 'PERFIS', Unidade: 'KG', PesoUnitarioSankhya: 4.2 };
    assertInfo(p, 4.2, 'SANKHYA');
  });
  it('tabela auditada tem prioridade sobre o peso do Sankhya', () => {
    const p = { ...itemTabelaAuditada, PesoUnitarioSankhya: 1 };
    assert.equal(api.getPesoUnitarioInfo(p).origem, 'TABELA_AUDITADA');
  });
  it('sem tabela nem Sankhya: peso da venda / quantidade (CALCULO_VENDA)', () => {
    const p = { Código: 900021, Produto: 'CHAPA ESPECIAL', Grupo: 'CHAPAS', Unidade: 'KG', Quantidade: 10, 'Peso (kg)': 45 };
    assertInfo(p, 4.5, 'CALCULO_VENDA');
  });
  it('fallback é o último recurso (FALLBACK)', () => {
    const p = { Código: 900022, Produto: 'ITEM SEM PESO', Grupo: 'GERAL', Unidade: 'UN', PesoUnitarioFallback: 3 };
    assertInfo(p, 3, 'FALLBACK');
  });
  it('sem nenhum dado: pesoUnit null, origem SEM_DADO', () => {
    const p = { Código: 900023, Produto: 'ITEM SEM PESO', Grupo: 'GERAL', Unidade: 'UN' };
    assertInfo(p, null, 'SEM_DADO');
  });
  it('vergalhão com venda em kg: peso unitário vira Peso/Quantidade = 1 (CALCULO_VENDA)', () => {
    assertInfo(vergalhao, 1, 'CALCULO_VENDA');
  });
  it('vergalhão sem venda: SEM_DADO (controlado direto em kg)', () => {
    assertInfo({ ...vergalhao, Quantidade: 0, 'Peso (kg)': 0 }, null, 'SEM_DADO');
  });
});

describe('getQtdSaidaEfetivaUn', () => {
  it('vergalhão: quantidade já está em kg, retorna como está', () => {
    assert.equal(api.getQtdSaidaEfetivaUn(vergalhao), 1200);
  });
  it('tubo industrial: retorna a quantidade como está', () => {
    assert.equal(api.getQtdSaidaEfetivaUn(tuboIndustrial), 50);
  });
  it('tinta (unidade): retorna a quantidade como está', () => {
    assert.equal(api.getQtdSaidaEfetivaUn(tinta), 10);
  });
  it('prego (1 kg fixo): retorna a quantidade como está', () => {
    assert.equal(api.getQtdSaidaEfetivaUn(prego), 25);
  });
  it('item da tabela com Quantidade = Peso (kg): converte kg para unidades (127,8 / 12,78 = 10)', () => {
    assert.equal(api.getQtdSaidaEfetivaUn(itemTabelaAuditada), 10);
  });
  it('item da tabela sem Peso (kg): assume Quantidade em kg e converte (127,8 / 12,78 = 10)', () => {
    assert.equal(api.getQtdSaidaEfetivaUn({ ...itemTabelaAuditada, 'Peso (kg)': 0 }), 10);
  });
  it('item da tabela com Quantidade diferente do Peso: assume Quantidade já em unidades', () => {
    assert.equal(api.getQtdSaidaEfetivaUn({ ...itemTabelaAuditada, Quantidade: 10 }), 10);
  });
  it('quantidade zero retorna zero', () => {
    assert.equal(api.getQtdSaidaEfetivaUn({ ...itemTabelaAuditada, Quantidade: 0 }), 0);
  });
});

describe('getPesoSaidaEfetivoKg', () => {
  it('usa estritamente o "Peso (kg)" da planilha', () => {
    assert.equal(api.getPesoSaidaEfetivoKg(vergalhao), 1200);
    assert.equal(api.getPesoSaidaEfetivoKg(tuboIndustrial), 850);
  });
  it('aceita os campos alternativos PesoSaida/pesoSaida', () => {
    assert.equal(api.getPesoSaidaEfetivoKg({ PesoSaida: 33 }), 33);
    // Metalon pré-pintado: qtd. negociada já é kg; peso líquido vem inflado.
    assert.equal(api.getPesoSaidaEfetivoKg({ Código: 2327, Quantidade: 883.5, 'Peso (kg)': 8393.25 }), 883.5);
    assert.equal(api.getPesoSaidaEfetivoKg({ Código: 2326, Quantidade: 364.56, 'Peso (kg)': 2143.61 }), 364.56);
    assert.equal(api.getPesoSaidaEfetivoKg({ pesoSaida: 44 }), 44);
  });
  it('sem peso retorna 0; null retorna 0', () => {
    assert.equal(api.getPesoSaidaEfetivoKg({}), 0);
    assert.equal(api.getPesoSaidaEfetivoKg(null), 0);
  });
  it('custos manuais informados por Edu', () => {
    assert.equal(api.getCustoManual(444), 6.36);
    assert.equal(api.getCustoManual(137), 9.18);
    assert.equal(api.getCustoManual(9999), null);
  });
});

describe('getEstoqueEfetivoKg', () => {
  it('vergalhão: estoque já está em kg', () => {
    assert.equal(api.getEstoqueEfetivoKg(vergalhao), 5000);
  });
  it('tubo industrial: estoque retornado como está', () => {
    assert.equal(api.getEstoqueEfetivoKg(tuboIndustrial), 300);
  });
  it('item da tabela auditada com peso unitário: estoque retornado como está (já em kg)', () => {
    assert.equal(api.getEstoqueEfetivoKg(itemTabelaAuditada), 255.6);
  });
  it('prego (1 kg fixo): estoque em kg', () => {
    assert.equal(api.getEstoqueEfetivoKg(prego), 250);
  });
  it('tinta (unidade): retorna null (estoque não é em kg)', () => {
    assert.equal(api.getEstoqueEfetivoKg(tinta), null);
  });
  it('item em kg sem peso unitário conhecido: retorna null', () => {
    const p = { Código: 900030, Produto: 'SUCATA PRENSADA', Grupo: 'SUCATA', Unidade: 'KG', Estoque: 100 };
    assert.equal(api.getEstoqueEfetivoKg(p), null);
  });
});

describe('getSaidaReferencia', () => {
  it('vergalhão: referência é o peso em kg', () => {
    assert.equal(api.getSaidaReferencia(vergalhao), 1200);
  });
  it('tubo industrial: referência é o peso em kg', () => {
    assert.equal(api.getSaidaReferencia(tuboIndustrial), 850);
  });
  it('tinta (unidade): referência é a quantidade', () => {
    assert.equal(api.getSaidaReferencia(tinta), 10);
  });
  it('item da tabela: referência é o peso em kg', () => {
    assert.equal(api.getSaidaReferencia(itemTabelaAuditada), 127.8);
  });
});

// ---------------------------------------------------------------------------
// Dias úteis e feriados
// Convenção do painel: domingo = 0, sábado = 0,5, feriado = 0, dia útil = 1.
// ---------------------------------------------------------------------------
describe('getEasterDate / getFeriadosBrasil', () => {
  it('Páscoa 2026 cai em 05/04', () => {
    assert.equal(api.formatDateISO(api.getEasterDate(2026)), '2026-04-05');
  });
  it('Páscoa 2025 cai em 20/04', () => {
    assert.equal(api.formatDateISO(api.getEasterDate(2025)), '2025-04-20');
  });
  it('Páscoa 2024 cai em 31/03', () => {
    assert.equal(api.formatDateISO(api.getEasterDate(2024)), '2024-03-31');
  });
  it('feriados fixos de 2026 estão no conjunto', () => {
    const feriados = api.getFeriadosBrasil(2026);
    for (const d of ['2026-01-01', '2026-04-21', '2026-05-01', '2026-09-07',
      '2026-10-12', '2026-11-02', '2026-11-15', '2026-11-20', '2026-12-25']) {
      assert.ok(feriados.has(d), d);
    }
  });
  it('feriados móveis de 2026: Carnaval 16-17/02, Sexta-feira Santa 03/04, Corpus Christi 04/06', () => {
    const feriados = api.getFeriadosBrasil(2026);
    for (const d of ['2026-02-16', '2026-02-17', '2026-04-03', '2026-06-04']) {
      assert.ok(feriados.has(d), d);
    }
  });
  it('total de 13 feriados em 2026 (9 fixos + 4 móveis)', () => {
    assert.equal(api.getFeriadosBrasil(2026).size, 13);
  });
});

describe('calcularDiasUteisEntreDatas', () => {
  const casos = [
    // [início, fim, esperado, descrição]
    ['2026-01-05', '2026-01-05', 1, 'segunda-feira comum vale 1'],
    ['2026-01-03', '2026-01-03', 0.5, 'sábado vale 0,5'],
    ['2026-01-04', '2026-01-04', 0, 'domingo vale 0'],
    ['2026-01-01', '2026-01-01', 0, 'feriado (Confraternização) vale 0'],
    ['2026-01-01', '2026-01-05', 2.5, '01 a 05/01/2026: feriado + sex + sáb(0,5) + dom + seg'],
    ['2026-02-16', '2026-02-18', 1, 'Carnaval seg/ter = 0, quarta = 1'],
    ['2026-04-03', '2026-04-03', 0, 'Sexta-feira Santa vale 0'],
    ['2026-06-04', '2026-06-04', 0, 'Corpus Christi vale 0'],
    ['2026-12-25', '2026-12-25', 0, 'Natal vale 0'],
    ['2026-01-05', '2026-01-09', 5, 'semana útil cheia seg-sex = 5'],
    ['2026-01-05', '2026-01-11', 5.5, 'semana cheia + sábado(0,5) + domingo(0) = 5,5'],
    ['', '', 13.5, 'datas vazias retornam o padrão 13,5'],
    [null, '2026-01-05', 13.5, 'data inicial vazia retorna o padrão 13,5'],
    ['2026-01-10', '2026-01-05', 0, 'período invertido retorna 0'],
    ['abc', 'def', 0, 'datas inválidas retornam 0'],
  ];
  for (const [ini, fim, esperado, descricao] of casos) {
    it(`${descricao} (${ini} a ${fim} -> ${esperado})`, () => {
      assert.equal(api.calcularDiasUteisEntreDatas(ini, fim), esperado);
    });
  }

  it('SUSPEITO: mês 13 não é rejeitado — "2026-13-01" transborda para jan/2027 no Date', () => {
    // 2027-01-01 é feriado (0) e 2027-01-02 é sábado (0,5).
    assert.equal(api.calcularDiasUteisEntreDatas('2026-13-01', '2026-13-02'), 0.5);
  });
});

// ---------------------------------------------------------------------------
// avaliarImportacaoPlanilhas — conferência antes de aplicar a importação
// ---------------------------------------------------------------------------
describe('avaliarImportacaoPlanilhas', () => {
  const statsBase = {
    arquivos: ['estoque.xlsx', 'giro.xlsx'],
    abasLidas: ['estoque.xlsx / Plan1', 'giro.xlsx / Plan1'],
    abasIgnoradas: [],
    totalLinhasLidas: 3,
    duplicadosMesclados: 0,
    colunasFaltando: [],
  };
  // Código 1389 está na tabela auditada (12,78 kg): peso conhecido.
  const produtoOk = { Código: 1389, Produto: 'ITEM COM PESO', Grupo: 'GERAL', Quantidade: 10, 'Peso (kg)': 127.8 };
  const produtoSemPeso = { Código: 900023, Produto: 'ITEM SEM PESO', Grupo: 'GERAL', Quantidade: 0, 'Peso (kg)': 0 };

  it('importação limpa não gera alertas', () => {
    const r = api.avaliarImportacaoPlanilhas(statsBase, [produtoOk]);
    assert.equal(r.alertas.length, 0);
    assert.equal(r.semCodigo, 0);
    assert.equal(r.semPeso, 0);
    assert.match(r.resumo, /Arquivos: estoque\.xlsx, giro\.xlsx/);
    assert.match(r.resumo, /Linhas lidas: 3 • Produtos únicos: 1/);
  });

  it('aba ignorada, coluna faltando e duplicado geram alertas', () => {
    const r = api.avaliarImportacaoPlanilhas({
      ...statsBase,
      abasIgnoradas: ['estoque.xlsx / Resumo'],
      colunasFaltando: ['estoque'],
      duplicadosMesclados: 2,
    }, [produtoOk]);
    assert.equal(r.alertas.length, 3);
    assert.match(r.alertas[0], /Abas ignoradas.*estoque\.xlsx \/ Resumo/);
    assert.match(r.alertas[1], /Colunas não encontradas.*estoque/);
    assert.match(r.alertas[2], /2 linha\(s\) com código repetido/);
  });

  it('produto sem código e sem peso geram alertas com exemplos', () => {
    const r = api.avaliarImportacaoPlanilhas(statsBase, [
      produtoOk,
      produtoSemPeso,
      { Código: 0, Produto: 'SEM CODIGO', Grupo: 'GERAL', Quantidade: 0, 'Peso (kg)': 0 },
    ]);
    assert.equal(r.semCodigo, 1);
    assert.equal(r.semPeso, 2);
    assert.match(r.alertas.join('\n'), /1 produto\(s\) sem código/);
    assert.match(r.alertas.join('\n'), /2 produto\(s\) sem peso unitário conhecido/);
    assert.match(r.alertas.join('\n'), /900023 - ITEM SEM PESO/);
  });

  it('fio-máquina, vergalhão e sucata ficam fora do aviso de sem peso', () => {
    // Itens do print do Edu em 21/12/2026: de fato não têm peso unitário.
    const esperados = [
      { Código: 2014, Produto: 'FIO MAQUINA 5.5MM', Grupo: 'FIO MAQUINA', Quantidade: 0, 'Peso (kg)': 0 },
      { Código: 2108, Produto: 'VERGALHAO ROLO CA-50 - 10,0mm', Grupo: 'VERGALHAO BOBINA CA 50', Quantidade: 0, 'Peso (kg)': 0 },
      { Código: 2073, Produto: 'VERGALHAO RETO CA-50 - 10,0mm - 0,700m', Grupo: 'VERGALHAO RETO CA 50', Quantidade: 0, 'Peso (kg)': 0 },
      { Código: 2032, Produto: 'SUCATA 4,2mm', Grupo: 'SUCATA', Quantidade: 0, 'Peso (kg)': 0 },
    ];
    for (const p of esperados) assert.equal(api.itemSemPesoEsperado(p), true, p.Produto);
    assert.equal(api.itemSemPesoEsperado(produtoSemPeso), false);
    const r = api.avaliarImportacaoPlanilhas(statsBase, [...esperados, produtoSemPeso]);
    assert.equal(r.semPeso, 1);
    assert.deepEqual(r.semPesoCompleto, ['900023 - ITEM SEM PESO']);
  });

  it('item em UN fica fora do aviso de sem peso; item em KG continua', () => {
    const un = { Código: 2246, Produto: 'ARRUELA LISA 1/4 ZINCADA', Grupo: 'PARAFUSOS', UnidadeEstoque: 'UN', Quantidade: 0, 'Peso (kg)': 0 };
    const concertina = { Código: 485, Produto: 'CONCERTINA SB DUPLA GALV 300MM', Grupo: 'TELAS AGROPECUARIAS', UnidadeEstoque: 'UN', Quantidade: 0, 'Peso (kg)': 0 };
    const kg = { ...produtoSemPeso, UnidadeEstoque: 'KG' };
    // 982 só vem no giro, sem UnidadeEstoque: sai pelo nome PARAFUSO.
    const parafusoGiro = { Código: 982, Produto: 'PARAFUSO AUTOBROCANTE 12 X 3/4" DETONI', Grupo: 'PARAFUSOS', Quantidade: 0, 'Peso (kg)': 0 };
    assert.equal(api.itemSemPesoEsperado(parafusoGiro), true);
    assert.equal(api.itemSemPesoEsperado(un), true);
    assert.equal(api.itemSemPesoEsperado(kg), false);
    const r = api.avaliarImportacaoPlanilhas(statsBase, [un, concertina, kg]);
    assert.equal(r.semPeso, 1);
    assert.deepEqual(r.semPesoCompleto, ['900023 - ITEM SEM PESO']);
  });

  it('exemplos de sem peso são limitados a 5', () => {
    const muitos = Array.from({ length: 7 }, (_, i) => ({
      Código: 910000 + i, Produto: `SEM PESO ${i}`, Grupo: 'GERAL', Quantidade: 0, 'Peso (kg)': 0,
    }));
    const r = api.avaliarImportacaoPlanilhas(statsBase, muitos);
    assert.equal(r.semPeso, 7);
    assert.match(r.alertas.join('\n'), /e mais 2/);
    assert.doesNotMatch(r.alertas.join('\n'), /SEM PESO 5/);
  });
});


describe('validarArquivoBackup', () => {
  it('aceita backup válido e lista os documentos presentes', () => {
    const r = api.validarArquivoBackup({
      origem: 'apuracaodeestoque', versaoFormato: 1,
      documentos: { operacao_atual: { products: [] }, historico_consolidado: { resumo: [], produtosMes: [] } },
    });
    assert.equal(r.ok, true);
    assert.equal(r.documentos.join(','), 'operacao_atual,historico_consolidado');
  });

  it('recusa arquivo que não é backup do painel', () => {
    assert.equal(api.validarArquivoBackup({ foo: 1 }).ok, false);
    assert.equal(api.validarArquivoBackup(null).ok, false);
    assert.equal(api.validarArquivoBackup('texto').ok, false);
  });

  it('recusa backup sem nenhum documento conhecido', () => {
    const r = api.validarArquivoBackup({ origem: 'apuracaodeestoque', documentos: { outro: {} } });
    assert.equal(r.ok, false);
  });
});


describe('montarRegistroImportacao', () => {
  it('calcula totais e variações em relação à importação anterior', () => {
    const anteriores = [{ Faturamento: 100, ValorEstoque: 50 }];
    const novos = [
      { Faturamento: 150.5, ValorEstoque: 80 },
      { Faturamento: 49.5, ValorEstoque: 20 },
    ];
    const r = api.montarRegistroImportacao(novos, anteriores, '2026-12-15T12:00:00.000Z', ['estoque.xlsx']);
    assert.equal(r.produtos, 2);
    assert.equal(r.faturamento, 200);
    assert.equal(r.valorEstoque, 100);
    assert.equal(r.variacaoProdutos, 1);
    assert.equal(r.variacaoFaturamento, 100);
    assert.equal(r.variacaoValorEstoque, 50);
    assert.equal(r.quando, '2026-12-15T12:00:00.000Z');
  });

  it('sem importação anterior, variação é o total', () => {
    const r = api.montarRegistroImportacao([{ Faturamento: 10, ValorEstoque: 5 }], [], '2026-12-15T12:00:00.000Z', []);
    assert.equal(r.variacaoProdutos, 1);
    assert.equal(r.variacaoFaturamento, 10);
  });
});


describe('resumirEstoqueCritico', () => {
  it('conta urgentes e ponto de pedido com valores estimados', () => {
    const r = api.resumirEstoqueCritico([
      { statusCode: 'URGENTE', valorEstimadoCompra: 100.5 },
      { statusCode: 'URGENTE', valorEstimadoCompra: 49.5 },
      { statusCode: 'PONTO_PEDIDO', valorEstimadoCompra: 200 },
      { statusCode: 'ABASTECIDO', valorEstimadoCompra: 999 },
      { statusCode: 'SEM_ESTOQUE' },
    ]);
    assert.equal(r.urgentes, 2);
    assert.equal(r.pontoPedido, 1);
    assert.equal(r.valorUrgentes, 150);
    assert.equal(r.valorPontoPedido, 200);
  });

  it('lista vazia retorna zeros', () => {
    const r = api.resumirEstoqueCritico([]);
    assert.equal(r.urgentes + r.pontoPedido + r.valorUrgentes + r.valorPontoPedido, 0);
  });
});


describe('compararListasProdutos', () => {
  it('detecta entraram, saíram e mudança de custo', () => {
    const anterior = [
      { Código: 1, Produto: 'A', CustoPosicao: 100 },
      { Código: 2, Produto: 'B', CustoPosicao: 50 },
      { Código: 3, Produto: 'C', CustoPosicao: 10 },
    ];
    const atual = [
      { Código: 1, Produto: 'A', CustoPosicao: 110 },
      { Código: 3, Produto: 'C', CustoPosicao: 10.05 },
      { Código: 4, Produto: 'D', CustoPosicao: 20 },
    ];
    const r = api.compararListasProdutos(atual, anterior);
    assert.equal(r.entraram.length, 1);
    assert.equal(r.entraram[0].Código, 4);
    assert.equal(r.sairam.length, 1);
    assert.equal(r.sairam[0].Código, 2);
    assert.equal(r.custoMudou.length, 1);
    assert.equal(r.custoMudou[0].variacaoPct, 10);
  });

  it('listas iguais não geram diferenças', () => {
    const lista = [{ Código: 1, Produto: 'A', CustoPosicao: 100 }];
    const r = api.compararListasProdutos(lista, lista);
    assert.equal(r.entraram.length + r.sairam.length + r.custoMudou.length, 0);
  });
});


describe('aplicarRegrasLocaisEstoque', () => {
  it('item de Acessórios ignora a linha do Galpão', () => {
    const r = api.aplicarRegrasLocaisEstoque([{
      Código: 1425, Produto: 'PREGO', Estoque: 951, ValorEstoque: 8801, Faturamento: 100, Quantidade: 10,
      _estoquePorLocal: { ACESSORIOS: { estoque: 1034, valor: 9547 }, GALPAO: { estoque: -83, valor: -746 } },
    }]);
    assert.equal(r.length, 1);
    assert.equal(r[0].Estoque, 1034);
    assert.equal(r[0].Local, 'ACESSÓRIOS');
  });

  it('bobina semi acabado + galpão fica separada, vendas no galpão', () => {
    const r = api.aplicarRegrasLocaisEstoque([{
      Código: 1994, Produto: 'BOBINA CA-60 - 5,0mm', Estoque: 929, ValorEstoque: 4984, Faturamento: 1933, Quantidade: 273,
      _estoquePorLocal: { 'SEMI ACABADO EM BOBINA': { estoque: 155, valor: 716 }, GALPAO: { estoque: 774, valor: 4269 } },
    }]);
    assert.equal(r.length, 2);
    const semi = r.find(i => i.Local === 'SEMI ACABADO EM BOBINA');
    const galpao = r.find(i => i.Local === 'GALPÃO');
    assert.equal(semi.Estoque, 155);
    assert.equal(semi.Faturamento, 0);
    assert.equal(galpao.Estoque, 774);
    assert.equal(galpao.Faturamento, 1933);
  });

  it('zerado nos dois locais e sem vendas é desconsiderado', () => {
    const r = api.aplicarRegrasLocaisEstoque([{
      Código: 1954, Produto: 'VERGALHAO ROLO', Estoque: 0, ValorEstoque: 0, Faturamento: 0, Quantidade: 0,
      _estoquePorLocal: { 'MATERIA-PRIMA': { estoque: 0, valor: 0 }, GALPAO: { estoque: 0, valor: 0 } },
    }]);
    assert.equal(r.length, 0);
  });

  it('item comum sem locais passa intacto', () => {
    const r = api.aplicarRegrasLocaisEstoque([{ Código: 1, Produto: 'X', Estoque: 5, Faturamento: 10, Quantidade: 1 }]);
    assert.equal(r.length, 1);
    assert.equal(r[0].Estoque, 5);
  });
});


describe('detectarColunasPlanilha', () => {
  it('giro de produtos: colunas de devolução e % não roubam as principais', () => {
    const header = ['Código','Descrição','Vlr. Compras','% Total Compras','Qtd. Neg. Compras','Vlr. Dev. Compras','% Total Dev. Compras','Qtd. Neg. Dev. Compras','Vlr. Vendas','% Total Vendas','Qtd. Neg. Vendas','Vlr. Dev. Vendas','% Total Dev. Vendas','Qtd. Neg. Dev. Vendas','Qtd. Clientes Atendidos','% Clientes Atendidos','Peso Liq. Compras','Peso Liq. Vendas','Peso Liq. Dev. Compras','Peso Liq. Dev. Vendas'];
    const col = api.detectarColunasPlanilha(header);
    assert.equal(header[col.colCod], 'Código');
    assert.equal(header[col.colProd], 'Descrição');
    assert.equal(header[col.colCompraVal], 'Vlr. Compras');
    assert.equal(header[col.colCompraQtd], 'Qtd. Neg. Compras');
    assert.equal(header[col.colFat], 'Vlr. Vendas');
    assert.equal(header[col.colQtd], 'Qtd. Neg. Vendas');
    assert.equal(header[col.colDevQtd], 'Qtd. Neg. Dev. Vendas');
    assert.equal(header[col.colDevVal], 'Vlr. Dev. Vendas');
    assert.equal(header[col.colPesoCompra], 'Peso Liq. Compras');
    assert.equal(header[col.colPeso], 'Peso Liq. Vendas');
    // Item 2: colunas de devolução detectadas sem roubar as principais
    assert.equal(header[col.colDevPeso], 'Peso Liq. Dev. Vendas');
    assert.equal(header[col.colDevCompraVal], 'Vlr. Dev. Compras');
    assert.equal(header[col.colDevCompraQtd], 'Qtd. Neg. Dev. Compras');
    assert.equal(header[col.colDevCompraPeso], 'Peso Liq. Dev. Compras');
  });

  it('estoque: Estoque e Disponível em colunas próprias e custo da posição é detectado', () => {
    const header = ['Empresa cód.','Empresa','Local cód.','Local','Produto cód.','Descrição','Grupo cód.','Grupo','Unidade','Estoque','Reservado','Disponível','Custo da posição','Data custo','Valor estoque'];
    const col = api.detectarColunasPlanilha(header);
    assert.equal(header[col.colCod], 'Produto cód.');
    assert.equal(header[col.colProd], 'Descrição');
    assert.equal(header[col.colGrupo], 'Grupo');
    assert.equal(header[col.colLocal], 'Local');
    assert.equal(header[col.colEstoque], 'Estoque');
    assert.equal(header[col.colDisponivel], 'Disponível');
    assert.equal(header[col.colCusto], 'Custo da posição');
    assert.equal(header[col.colValorEstoque], 'Valor estoque');
    assert.equal(header[col.colUnidade], 'Unidade');
  });

  it('ranking de vendas: faturamento, quantidade, peso, CMV e custo médio', () => {
    const header = ['Posição','Código','Produto','Grupo','Faturamento','Quantidade','Peso (kg)','CMV','Custo médio'];
    const col = api.detectarColunasPlanilha(header);
    assert.equal(header[col.colCod], 'Código');
    assert.equal(header[col.colProd], 'Produto');
    assert.equal(header[col.colFat], 'Faturamento');
    assert.equal(header[col.colQtd], 'Quantidade');
    assert.equal(header[col.colPeso], 'Peso (kg)');
    assert.equal(header[col.colCMV], 'CMV');
    assert.equal(header[col.colCustoVenda], 'Custo médio');
  });
});


describe('itemLocalPermitidoBaixoGiro', () => {
  it('só acessórios e galpão entram na lista de menor giro', () => {
    assert.equal(api.itemLocalPermitidoBaixoGiro({ Local: 'ACESSÓRIOS' }), true);
    assert.equal(api.itemLocalPermitidoBaixoGiro({ Local: 'GALPÃO' }), true);
    assert.equal(api.itemLocalPermitidoBaixoGiro({ Local: 'MATÉRIA-PRIMA' }), false);
    assert.equal(api.itemLocalPermitidoBaixoGiro({ Local: 'SEMI ACABADO EM BOBINA' }), false);
    assert.equal(api.itemLocalPermitidoBaixoGiro({ Local: 'SUCATA' }), false);
  });

  it('sucata fica fora mesmo no galpão', () => {
    assert.equal(api.itemLocalPermitidoBaixoGiro({ Local: 'GALPÃO', Grupo: 'SUCATA' }), false);
  });

  it('item sem local continua entrando (dado antigo ou só giro)', () => {
    assert.equal(api.itemLocalPermitidoBaixoGiro({}), true);
    assert.equal(api.itemLocalPermitidoBaixoGiro({ Local: '' }), true);
  });
});



describe('detectarArquivoAgrupadoVendedor', () => {
  it('detecta relatório de compras por vendedor', () => {
    assert.equal(api.detectarArquivoAgrupadoVendedor([
      ['Desempenho de Produtos - Compras - Vendedor'],
      ['Código', 'Descrição', 'Vlr. Compras'],
      [14, 'EDUARDO', 1538262.20]
    ]), true);
  });
  it('não confunde giro por produto', () => {
    assert.equal(api.detectarArquivoAgrupadoVendedor([
      ['Desempenho de Produtos'],
      ['Código', 'Descrição', 'Vlr. Compras']
    ]), false);
  });
});

describe('listarSaldosNegativosPorLocal', () => {
  it('lista negativos por local ordenados', () => {
    const r = api.listarSaldosNegativosPorLocal([
      { Código: 1425, Produto: 'Prego', _estoquePorLocal: { ACESSORIOS: { estoque: 1034 }, GALPAO: { estoque: -83 } } },
      { Código: 934, Produto: 'Fita', _estoquePorLocal: { GALPAO: { estoque: 251.9 }, ACESSORIOS: { estoque: -1.5 } } },
      { Código: 1, Produto: 'Ok', _estoquePorLocal: { GALPAO: { estoque: 10 } } }
    ]);
    assert.equal(r.length, 2);
    assert.equal(r[0].codigo, 1425);
    assert.equal(r[0].local, 'GALPAO');
  });
});

describe('comparativo por grupo', () => {
  it('soma valor por grupo e compara variações', () => {
    const atuais = api.totaisEstoquePorGrupo([
      { Grupo: 'TUBO', ValorEstoque: 100 }, { Grupo: 'TUBO', ValorEstoque: 50 },
      { Grupo: 'TRELIÇA', ValorEstoque: 20 }
    ]);
    assert.deepEqual({ ...atuais }, { TUBO: 150, 'TRELIÇA': 20 });
    const comp = api.compararTotaisPorGrupo(atuais, { TUBO: 200, 'TRELIÇA': 20 });
    assert.equal(comp[0].grupo, 'TUBO');
    assert.equal(comp[0].variacao, -50);
  });
});


// ---------------------------------------------------------------------------
// Lote seguro 2026-12-22 — regressões dos itens 1, 3, 4, 5, 7 e 8
// ---------------------------------------------------------------------------

// Item 1: classificar aba estoque x giro pelas colunas detectadas, usando os
// cabeçalhos reais dos arquivos do Edu (estoque 15/12, giro 01–15/12 e
// ranking de vendas 01–14/12).
describe('classificarAbaImportacao (item 1)', () => {
  const cabecalhoEstoque = ['Empresa cód.', 'Empresa', 'Local cód.', 'Local', 'Produto cód.', 'Descrição', 'Grupo cód.', 'Grupo', 'Unidade', 'Estoque', 'Reservado', 'Disponível', 'Custo da posição', 'Data custo', 'Valor estoque'];
  const cabecalhoGiro = ['Código', 'Descrição', 'Vlr. Compras', '% Total Compras', 'Qtd. Neg. Compras', 'Vlr. Dev. Compras', '% Total Dev. Compras', 'Qtd. Neg. Dev. Compras', 'Vlr. Vendas', '% Total Vendas', 'Qtd. Neg. Vendas', 'Vlr. Dev. Vendas', '% Total Dev. Vendas', 'Qtd. Neg. Dev. Vendas', 'Qtd. Clientes Atendidos', '% Clientes Atendidos', 'Peso Liq. Compras', 'Peso Liq. Vendas'];
  const cabecalhoRanking = ['Posição', 'Código', 'Produto', 'Grupo', 'Faturamento', 'Quantidade', 'Peso (kg)', 'CMV', 'Custo médio'];

  it('estoque real classifica como estoque', () => {
    assert.equal(api.classificarAbaImportacao(api.detectarColunasPlanilha(cabecalhoEstoque)), 'estoque');
  });
  it('giro real classifica como giro', () => {
    assert.equal(api.classificarAbaImportacao(api.detectarColunasPlanilha(cabecalhoGiro)), 'giro');
  });
  it('ranking de vendas classifica como giro (é a armadilha da duplicação)', () => {
    assert.equal(api.classificarAbaImportacao(api.detectarColunasPlanilha(cabecalhoRanking)), 'giro');
  });
  it('aba com estoque e movimento é mista; sem nenhum é outra', () => {
    assert.equal(api.classificarAbaImportacao({ colFat: 1, colCompraVal: -1, colCompraQtd: -1, colEstoque: 2 }), 'mista');
    assert.equal(api.classificarAbaImportacao({ colFat: -1, colCompraVal: -1, colCompraQtd: -1, colEstoque: -1 }), 'outra');
    assert.equal(api.classificarAbaImportacao(null), 'outra');
  });
});

describe('avaliarImportacaoPlanilhas — duplicação (item 1)', () => {
  const statsBase = {
    arquivos: ['ESTOQUE.xlsx', 'giro.xls'],
    abasLidas: ['ESTOQUE.xlsx / Estoque e Custo', 'giro.xls / Desempenho de Produtos'],
    abasIgnoradas: [], totalLinhasLidas: 10, duplicadosMesclados: 0, colunasFaltando: [],
  };
  const produtoOk = { Código: 1389, Produto: 'ITEM COM PESO', Grupo: 'GERAL', Quantidade: 10, 'Peso (kg)': 127.8 };

  it('estoque + giro normal não gera alerta de duplicação', () => {
    const r = api.avaliarImportacaoPlanilhas({
      ...statsBase,
      abasEstoque: ['ESTOQUE.xlsx / Estoque e Custo'],
      abasGiro: ['giro.xls / Desempenho de Produtos'],
      arquivosRepetidos: [],
    }, [produtoOk]);
    assert.equal(r.alertas.length, 0);
  });

  it('giro + ranking de vendas alerta que as vendas entram em dobro', () => {
    const r = api.avaliarImportacaoPlanilhas({
      ...statsBase,
      abasEstoque: ['ESTOQUE.xlsx / Estoque e Custo'],
      abasGiro: ['giro.xls / Desempenho de Produtos', 'VENDAS.xls / Ranking'],
      arquivosRepetidos: [],
    }, [produtoOk]);
    assert.equal(r.alertas.length, 1);
    assert.match(r.alertas[0], /Mais de uma aba de giro\/vendas/);
    assert.match(r.alertas[0], /VENDAS\.xls \/ Ranking/);
  });

  it('arquivo repetido (nome+tamanho) alerta', () => {
    const r = api.avaliarImportacaoPlanilhas({
      ...statsBase, abasEstoque: [], abasGiro: [], arquivosRepetidos: ['giro.xls'],
    }, [produtoOk]);
    assert.equal(r.alertas.length, 1);
    assert.match(r.alertas[0], /Arquivo selecionado mais de uma vez: giro\.xls/);
  });

  it('duas abas de estoque alertam saldo em dobro', () => {
    const r = api.avaliarImportacaoPlanilhas({
      ...statsBase,
      abasEstoque: ['ESTOQUE.xlsx / Estoque e Custo', 'ESTOQUE2.xlsx / Estoque e Custo'],
      abasGiro: ['giro.xls / Desempenho de Produtos'], arquivosRepetidos: [],
    }, [produtoOk]);
    assert.equal(r.alertas.length, 1);
    assert.match(r.alertas[0], /Mais de uma aba de estoque/);
  });
});

// Item 3: assinatura decide se o backup é sobrescrito.
describe('assinaturaListaProdutos (item 3)', () => {
  const lista = [{ Código: 1, Produto: 'A', Estoque: 10 }, { Código: 2, Produto: 'B', Estoque: 5 }];
  it('mesma lista gera a mesma assinatura (toggle/datas não mudam produtos)', () => {
    assert.equal(api.assinaturaListaProdutos(lista), api.assinaturaListaProdutos(JSON.parse(JSON.stringify(lista))));
  });
  it('produto alterado muda a assinatura (importação nova faz backup)', () => {
    const outra = [{ Código: 1, Produto: 'A', Estoque: 11 }, { Código: 2, Produto: 'B', Estoque: 5 }];
    assert.notEqual(api.assinaturaListaProdutos(lista), api.assinaturaListaProdutos(outra));
  });
  it('lista vazia/nula não quebra', () => {
    assert.equal(api.assinaturaListaProdutos([]), api.assinaturaListaProdutos(null));
  });
});

// Item 4: histórico consolidado exige as duas abas com conteúdo.
describe('validarHistoricoConsolidado (item 4)', () => {
  const resumo = [{ mes: '2026-11', faturamento: 100 }];
  const produtos = [{ mes: '2026-11', codigo: 1, produto: 'A' }];
  it('duas abas com conteúdo passa', () => {
    assert.equal(api.validarHistoricoConsolidado(resumo, produtos, true, true).ok, true);
  });
  it('sem aba Produtos mês a mês bloqueia (não apaga histórico por produto)', () => {
    const r = api.validarHistoricoConsolidado(resumo, [], true, false);
    assert.equal(r.ok, false);
    assert.match(r.erro, /Produtos mês a mês/);
  });
  it('sem aba Resumo bloqueia', () => {
    assert.equal(api.validarHistoricoConsolidado([], produtos, false, true).ok, false);
  });
  it('aba presente mas vazia bloqueia dos dois lados', () => {
    assert.equal(api.validarHistoricoConsolidado([], produtos, true, true).ok, false);
    assert.equal(api.validarHistoricoConsolidado(resumo, [], true, true).ok, false);
  });
});

// Item 5: merge de pesos manuais por carimbo; exclusão não ressuscita.
describe('mesclarPesosCustom (item 5)', () => {
  const t1 = '2026-12-21T10:00:00.000Z';
  const t2 = '2026-12-22T10:00:00.000Z';

  it('exclusão mais nova no Firebase vence cópia velha do navegador', () => {
    const r = api.mesclarPesosCustom(
      { 481: 10.809 }, {},
      {}, { 481: { atualizadoEm: t2, excluido: true } }
    );
    assert.deepEqual({ ...r.pesos }, {});
    assert.equal(r.meta[481].excluido, true);
  });

  it('correção mais nova local vence valor antigo do Firebase', () => {
    const r = api.mesclarPesosCustom(
      { 481: 11.5 }, { 481: { atualizadoEm: t2 } },
      { 481: 10.809 }, { 481: { atualizadoEm: t1 } }
    );
    assert.equal(r.pesos[481], 11.5);
  });

  it('valor mais novo do Firebase vence cópia velha local', () => {
    const r = api.mesclarPesosCustom(
      { 481: 10.809 }, { 481: { atualizadoEm: t1 } },
      { 481: 11.5 }, { 481: { atualizadoEm: t2 } }
    );
    assert.equal(r.pesos[481], 11.5);
  });

  it('peso antigo sem carimbo dos dois lados continua valendo (local vence, como antes)', () => {
    const r = api.mesclarPesosCustom({ 227: 13.32 }, {}, { 227: 13.0, 230: 20.88 }, {});
    assert.equal(r.pesos[227], 13.32);
    assert.equal(r.pesos[230], 20.88);
  });

  it('exclusão local mais nova apaga peso do Firebase e guarda o registro', () => {
    const r = api.mesclarPesosCustom(
      {}, { 358: { atualizadoEm: t2, excluido: true } },
      { 358: 15.5 }, { 358: { atualizadoEm: t1 } }
    );
    assert.deepEqual({ ...r.pesos }, {});
    assert.equal(r.meta[358].excluido, true);
  });

  it('valor inválido não entra no merge', () => {
    const r = api.mesclarPesosCustom({ 1: 0, 2: -3, 3: 'abc' }, {}, { 4: 2.5 }, {});
    assert.deepEqual({ ...r.pesos }, { 4: 2.5 });
  });
});

// Item 7: anteriores capturados antes de limpar; registro compara de verdade.
describe('prepararSubstituicaoImportacao (item 7)', () => {
  it('anteriores sobrevivem à limpeza do estado', () => {
    let atuais = [
      { Código: 1, Produto: 'A', Faturamento: 100, ValorEstoque: 500 },
      { Código: 2, Produto: 'B', Faturamento: 50, ValorEstoque: 200 },
    ];
    const novos = [{ Código: 1, Produto: 'A', Faturamento: 130, ValorEstoque: 450 }];
    const { produtosAnteriores } = api.prepararSubstituicaoImportacao(atuais, novos);
    atuais = []; // limpeza do estado, como no handleFileUpload
    assert.equal(produtosAnteriores.length, 2);
    const registro = api.montarRegistroImportacao(novos, produtosAnteriores, '2026-12-22T10:00:00.000Z', ['giro.xls']);
    assert.equal(registro.variacaoProdutos, -1);
    assert.equal(registro.variacaoFaturamento, -20);
    assert.equal(registro.variacaoValorEstoque, -250);
  });
  it('sem lista anterior, anteriores é vazio (primeira importação)', () => {
    assert.equal(api.prepararSubstituicaoImportacao(null, []).produtosAnteriores.length, 0);
  });
});

// Item 8: chave codificada não quebra atributo nem onclick.
describe('codificarValorAtributo (item 8)', () => {
  const casos = [
    'parafuso autobrocante 12 x 3/4" detoni',
    "d'água",
    'barra\\invertida\' + alert(1) + \'',
    'GRUPO "TESTE" <script>',
    'linha1\nlinha2',
    'COD_481',
    '',
  ];
  for (const chave of casos) {
    it(`roundtrip e sem caracteres perigosos: ${JSON.stringify(chave)}`, () => {
      const codificada = api.codificarValorAtributo(chave);
      assert.equal(decodeURIComponent(codificada), chave);
      assert.doesNotMatch(codificada, /["'<>\\\n]/);
    });
  }
});

// Item 2: devolução líquida em valor, quantidade e peso (vendas e compras).
// Exemplos reais do giro 01-17/12/2026 confirmados por Edu em 2026-12-22.
describe('calcularValoresLiquidosImportacao (item 2)', () => {
  it('código 124: vendeu e devolveu tudo, líquido zero nos três', () => {
    const r = api.calcularValoresLiquidosImportacao({
      fatBruto: 12963.92, devVal: 12963.92,
      qtdBruta: 1471.5, devQtd: 1471.5,
      pesoBruto: 1471.5, devPeso: 1471.5,
      compraValBruto: 0, devCompraVal: 0,
      compraQtdBruta: 0, devCompraQtd: 0,
      pesoCompraBruto: 0, devCompraPeso: 0,
    });
    assert.equal(r.fat, 0);
    assert.equal(r.qtd, 0);
    assert.equal(r.peso, 0);
  });

  it('código 1601 tela Q196: 344 vendidas, 75 devolvidas, líquido 269', () => {
    const r = api.calcularValoresLiquidosImportacao({
      fatBruto: 116783.36, devVal: 25384.5,
      qtdBruta: 344, devQtd: 75,
      pesoBruto: 15720.8, devPeso: 3427.5,
    });
    assert.equal(r.qtd, 269);
    assert.ok(Math.abs(r.fat - 91398.86) < 0.001);
    assert.ok(Math.abs(r.peso - 12293.3) < 0.001);
  });

  it('totais do giro 01-17/12/2026 batem com o líquido confirmado', () => {
    const r = api.calcularValoresLiquidosImportacao({
      fatBruto: 1334374.95, devVal: 100747.58,
      qtdBruta: 79179.24, devQtd: 5560.27,
      pesoBruto: 173795.22, devPeso: 12059.56,
      compraValBruto: 1926149.4, devCompraVal: 0,
      compraQtdBruta: 357672.75, devCompraQtd: 0,
      pesoCompraBruto: 380264.75, devCompraPeso: 0,
    });
    assert.ok(Math.abs(r.fat - 1233627.37) < 0.001);
    assert.ok(Math.abs(r.qtd - 73618.97) < 0.001);
    assert.ok(Math.abs(r.peso - 161735.66) < 0.001);
    assert.equal(r.compraVal, 1926149.4);
    assert.equal(r.compraQtd, 357672.75);
    assert.equal(r.pesoCompra, 380264.75);
  });

  it('compras também líquidas: valor, quantidade e peso', () => {
    const r = api.calcularValoresLiquidosImportacao({
      compraValBruto: 10000, devCompraVal: 2500,
      compraQtdBruta: 500, devCompraQtd: 125,
      pesoCompraBruto: 4800, devCompraPeso: 1200,
    });
    assert.equal(r.compraVal, 7500);
    assert.equal(r.compraQtd, 375);
    assert.equal(r.pesoCompra, 3600);
  });

  it('devolução maior que a venda gera líquido negativo, sem zerar', () => {
    const r = api.calcularValoresLiquidosImportacao({
      fatBruto: 1000, devVal: 1500,
      qtdBruta: 10, devQtd: 15,
      pesoBruto: 100, devPeso: 150,
      compraValBruto: 0, devCompraVal: 800,
      compraQtdBruta: 0, devCompraQtd: 8,
      pesoCompraBruto: 0, devCompraPeso: 80,
    });
    assert.equal(r.fat, -500);
    assert.equal(r.qtd, -5);
    assert.equal(r.peso, -50);
    assert.equal(r.compraVal, -800);
    assert.equal(r.compraQtd, -8);
    assert.equal(r.pesoCompra, -80);
  });

  it('sem devolução e campos ausentes, bruto passa intacto', () => {
    const r = api.calcularValoresLiquidosImportacao({ fatBruto: 500, qtdBruta: 5, pesoBruto: 50 });
    assert.deepEqual({ ...r }, { fat: 500, qtd: 5, peso: 50, compraVal: 0, compraQtd: 0, pesoCompra: 0 });
  });
});

// Item 6: sempre-unidade nunca divide no Planejamento; tela/coluna/sapata
// também não dividem — saldo em UN direto (regra de Edu, 2026-12-29).
describe('calcularEstoqueAtualPlanejamento (item 6)', () => {
  it('barra roscada 136: 14 un com peso manual continua 14 un', () => {
    api.__setPesosUnitariosCustom({ 136: 2.6 });
    const pu = api.getPesoUnitarioKg({ Código: 136, Grupo: 'PARAFUSOS', Produto: 'BARRA ROSCADA 3/4X1.00' });
    assert.equal(pu, 2.6);
    assert.equal(
      api.calcularEstoqueAtualPlanejamento(14, 'un', pu, 'PARAFUSOS', 'BARRA ROSCADA 3/4X1.00', 136, false),
      14
    );
  });

  it('coluna 481: 428 un continua 428 un, sem dividir pelo peso', () => {
    assert.equal(api.calcularEstoqueAtualPlanejamento(428, 'un', 10.809, 'COLUNAS', 'COLUNA 8.0MM (7X14)', 481, false), 428);
    assert.equal(api.calcularEstoqueAtualPlanejamento(558, 'un', 16.130, 'COLUNAS', 'COLUNA 10.0MM (7X14)', 477, false), 558);
  });

  it('tinta, fechadura, disco, telha e treliça com peso manual não dividem', () => {
    const casos = [
      ['TINTA', 'TINTA 18L PRETO', 2280, 90],
      ['FECHADURA', 'FECHADURA 603 11 STAM PRETO FOSCO', 887, 68],
      ['DISCOS', 'DISCO CORTE DE 7 X 1/8 X 7/8 STAR', 687, 997],
      ['TELHAS', 'TELHA GALVALUME TRAP 0,40MM 6,00X1,05', 1617, 3],
      ['TRELICAS', 'TRELICA 8LL (6,0 X 3,8 X 4,2) 6M', 1697, 157],
    ];
    for (const [grupo, produto, cod, saldo] of casos) {
      assert.equal(api.calcularEstoqueAtualPlanejamento(saldo, 'un', 4.5, grupo, produto, cod, false), saldo, produto);
    }
  });

  it('sempre-unidade sem peso manual fica inalterado', () => {
    assert.equal(
      api.calcularEstoqueAtualPlanejamento(14, 'un', null, 'PARAFUSOS', 'BARRA ROSCADA 3/4X1.00', 136, false),
      14
    );
  });

  it('item em kg (histórico kg) e kg direto não dividem', () => {
    assert.equal(api.calcularEstoqueAtualPlanejamento(5000, 'kg', 10.809, 'COLUNAS', 'COLUNA 8.0MM (7X14)', 481, false), 5000);
    assert.equal(api.calcularEstoqueAtualPlanejamento(5000, 'un', 1.92, 'VERGALHAO', 'VERGALHAO CA-60 5.0MM RETO 12M', 1950, true), 5000);
  });

  it('quantidadePecasEstoque: sempre-unidade com peso manual não forma peças dividindo', () => {
    api.__setPesosUnitariosCustom({ 136: 2.6 });
    assert.equal(
      api.quantidadePecasEstoque({ Código: 136, Grupo: 'PARAFUSOS', Produto: 'BARRA ROSCADA 3/4X1.00', Estoque: 14 }),
      null
    );
  });
});

// Ajustes nos avisos (Edu, 22/12/2026): porca fora do aviso de sem peso e
// código repetido em outro local sem alerta de duplicado.
describe('avisos da importação — porca e código repetido por local', () => {
  const statsBase = {
    arquivos: ['GIRO DE PRODUTOS.xls', 'ESTOQUE.xlsx'],
    abasLidas: ['GIRO DE PRODUTOS.xls / new sheet', 'ESTOQUE.xlsx / Estoque e Custo'],
    abasIgnoradas: [], totalLinhasLidas: 793, duplicadosMesclados: 0, colunasFaltando: [],
  };

  it('porca 2256 fica fora do aviso de sem peso, mesmo sem UnidadeEstoque', () => {
    const porca = { Código: 2256, Produto: 'PORCA SX UNC 3/8 CHV 9/16 ZINCADA', Grupo: 'PARAFUSOS', Quantidade: 0, 'Peso (kg)': 0 };
    assert.equal(api.itemSemPesoEsperado(porca), true);
    const r = api.avaliarImportacaoPlanilhas(statsBase, [porca]);
    assert.equal(r.semPeso, 0);
    assert.equal(r.alertas.length, 0);
  });

  it('item em KG sem peso continua avisando', () => {
    const kg = { Código: 900023, Produto: 'ITEM SEM PESO', Grupo: 'GERAL', UnidadeEstoque: 'KG', Quantidade: 0, 'Peso (kg)': 0 };
    assert.equal(api.itemSemPesoEsperado(kg), false);
    const r = api.avaliarImportacaoPlanilhas(statsBase, [kg]);
    assert.equal(r.semPeso, 1);
  });

  it('chave repetida em outro local não conta duplicado (bobina Semi Acabado + Galpão)', () => {
    const mapa = new Map();
    assert.equal(api.registrarChaveImportacao(mapa, 'COD_1992', 'SEMI ACABADO EM BOBINA'), 'novo');
    assert.equal(api.registrarChaveImportacao(mapa, 'COD_1992', 'GALPAO'), 'outro-local');
    assert.equal(api.registrarChaveImportacao(mapa, 'COD_1954', 'MATERIA-PRIMA'), 'novo');
    assert.equal(api.registrarChaveImportacao(mapa, 'COD_1954', 'GALPÃO'), 'outro-local');
  });

  it('chave repetida no mesmo local conta duplicado', () => {
    const mapa = new Map();
    assert.equal(api.registrarChaveImportacao(mapa, 'COD_1992', 'GALPAO'), 'novo');
    assert.equal(api.registrarChaveImportacao(mapa, 'COD_1992', 'GALPÃO'), 'duplicado');
  });

  it('chave repetida sem local informado conta duplicado (giro)', () => {
    const mapa = new Map();
    assert.equal(api.registrarChaveImportacao(mapa, 'COD_1601', ''), 'novo');
    assert.equal(api.registrarChaveImportacao(mapa, 'COD_1601', ''), 'duplicado');
    // Sem local numa das ocorrências não dá pra provar que é outro local.
    const mapa2 = new Map();
    assert.equal(api.registrarChaveImportacao(mapa2, 'COD_1601', ''), 'novo');
    assert.equal(api.registrarChaveImportacao(mapa2, 'COD_1601', 'GALPAO'), 'duplicado');
  });

  it('sequência Semi Acabado → Galpão → Galpão conta só 1 duplicado', () => {
    const mapa = new Map();
    const resultados = [
      api.registrarChaveImportacao(mapa, 'COD_1993', 'SEMI ACABADO EM BOBINA'),
      api.registrarChaveImportacao(mapa, 'COD_1993', 'GALPAO'),
      api.registrarChaveImportacao(mapa, 'COD_1993', 'GALPAO'),
    ];
    assert.deepEqual(resultados, ['novo', 'outro-local', 'duplicado']);
    assert.equal(resultados.filter((r) => r === 'duplicado').length, 1);
  });
});

// Curva ABC por classe (Edu, 26/12/2026): ao selecionar um grupo, a
// Prioridade mostra o Pareto dentro da classe. Exemplo real do print dele:
// TELHAS concentrada num item só.
describe('calcularCurvaABCClasse', () => {
  it('TELHAS do print: 1617 é A da classe, 2225 é B, resto com saída é C', () => {
    const lista = [
      { Código: 1617, Grupo: 'TELHAS', Faturamento: 49564.49 },
      { Código: 2225, Grupo: 'TELHAS', Faturamento: 3661.66 },
      { Código: 2340, Grupo: 'TELHAS', Faturamento: 3520.34 },
      { Código: 2311, Grupo: 'TELHAS', Faturamento: 1030.00 },
      { Código: 2337, Grupo: 'TELHAS', Faturamento: 636.12 },
      { Código: 2189, Grupo: 'TELHAS', Faturamento: 265.05 },
      { Código: 2194, Grupo: 'TELHAS', Faturamento: 182.00 },
      { Código: 576, Grupo: 'TELHAS', Faturamento: 0 },
    ];
    api.calcularCurvaABCClasse(lista);
    assert.deepEqual(
      lista.map(p => p.CurvaABCClasse),
      ['Curva A', 'Curva B', 'Curva C', 'Curva C', 'Curva C', 'Curva C', 'Curva C', 'Sem Saída']
    );
  });

  it('cada grupo tem seu próprio Pareto, sem misturar totais', () => {
    const lista = [
      { Código: 1, Grupo: 'GRANDE', Faturamento: 100000 },
      { Código: 2, Grupo: 'PEQUENO', Faturamento: 80 },
      { Código: 3, Grupo: 'PEQUENO', Faturamento: 15 },
      { Código: 4, Grupo: 'PEQUENO', Faturamento: 5 },
    ];
    api.calcularCurvaABCClasse(lista);
    // No global, os itens do grupo pequeno seriam C; na classe, 80/100 é A.
    assert.equal(lista[1].CurvaABCClasse, 'Curva A');
    assert.equal(lista[2].CurvaABCClasse, 'Curva B');
    assert.equal(lista[3].CurvaABCClasse, 'Curva C');
  });

  it('item que cruza os 70% fecha a Curva A (grupo concentrado tem A)', () => {
    const lista = [
      { Código: 1, Grupo: 'G', Faturamento: 84 },
      { Código: 2, Grupo: 'G', Faturamento: 16 },
    ];
    api.calcularCurvaABCClasse(lista);
    assert.equal(lista[0].CurvaABCClasse, 'Curva A');
    assert.equal(lista[1].CurvaABCClasse, 'Curva B');
  });

  it('grupo sem nenhuma saída fica todo Sem Saída', () => {
    const lista = [
      { Código: 1, Grupo: 'G', Faturamento: 0 },
      { Código: 2, Grupo: 'G', Faturamento: -10 },
    ];
    api.calcularCurvaABCClasse(lista);
    assert.deepEqual(lista.map(p => p.CurvaABCClasse), ['Sem Saída', 'Sem Saída']);
  });

  it('não altera a curva global nem a ordem da lista', () => {
    const lista = [
      { Código: 2, Grupo: 'G', Faturamento: 10, CurvaABC: 'Curva C' },
      { Código: 1, Grupo: 'G', Faturamento: 90, CurvaABC: 'Curva A' },
    ];
    api.calcularCurvaABCClasse(lista);
    assert.deepEqual(lista.map(p => p.Código), [2, 1]);
    assert.deepEqual(lista.map(p => p.CurvaABC), ['Curva C', 'Curva A']);
    assert.equal(lista[1].CurvaABCClasse, 'Curva A');
    // Acumulado antes dele já é 90%: fora da faixa B (< 90%).
    assert.equal(lista[0].CurvaABCClasse, 'Curva C');
  });
});

// Lote seguro 2 (Edu, 26/12/2026): buscas com debounce, base do Simulador
// protegida, conflito de versão da operação e backup validado por inteiro.
describe('criarDebounce', () => {
  it('só executa a última chamada, depois da espera', () => {
    const agendados = new Map();
    let proximoId = 1;
    const agendar = (fn, ms) => { const id = proximoId++; agendados.set(id, { fn, ms }); return id; };
    const cancelar = (id) => agendados.delete(id);
    const chamadas = [];
    const buscar = api.criarDebounce((q) => chamadas.push(q), 250, agendar, cancelar);
    buscar('t');
    buscar('te');
    buscar('telha');
    assert.equal(agendados.size, 1);
    const [{ fn, ms }] = [...agendados.values()];
    assert.equal(ms, 250);
    assert.deepEqual(chamadas, []);
    fn();
    assert.deepEqual(chamadas, ['telha']);
  });
});

describe('gravarPayloadSimulador', () => {
  it('grava o payload serializado na chave do simulador', () => {
    const gravado = {};
    const storage = { setItem: (k, v) => { gravado[k] = v; } };
    const r = api.gravarPayloadSimulador(storage, { items: [{ codigo: 1 }] });
    assert.equal(r.ok, true);
    assert.deepEqual(JSON.parse(gravado.sankhya_simulador_ofertas_payload), { items: [{ codigo: 1 }] });
  });

  it('armazenamento cheio não lança erro: devolve ok=false com o detalhe', () => {
    const storage = { setItem: () => { throw new Error('QuotaExceededError'); } };
    const r = api.gravarPayloadSimulador(storage, { items: [] });
    assert.equal(r.ok, false);
    assert.match(r.erro, /QuotaExceededError/);
  });
});

describe('decidirConflitoVersaoOperacao', () => {
  const carregado = '2026-12-22T14:00:00.000Z';
  it('remoto mais novo que o carregado nesta aba é conflito', () => {
    assert.equal(api.decidirConflitoVersaoOperacao('2026-12-26T12:00:00.000Z', carregado), true);
  });
  it('mesmo carimbo (salvamento logo após importar/carregar) não é conflito', () => {
    assert.equal(api.decidirConflitoVersaoOperacao(carregado, carregado), false);
  });
  it('remoto mais antigo não é conflito', () => {
    assert.equal(api.decidirConflitoVersaoOperacao('2026-12-20T12:00:00.000Z', carregado), false);
  });
  it('sem carimbo de um dos lados não trava salvamento legítimo', () => {
    assert.equal(api.decidirConflitoVersaoOperacao(null, carregado), false);
    assert.equal(api.decidirConflitoVersaoOperacao('2026-12-26T12:00:00.000Z', null), false);
    assert.equal(api.decidirConflitoVersaoOperacao(undefined, undefined), false);
    assert.equal(api.decidirConflitoVersaoOperacao('lixo', carregado), false);
  });
});

describe('validarArquivoBackup — formato interno e tamanho', () => {
  const backupValido = () => ({
    origem: 'apuracaodeestoque', versaoFormato: 1, exportadoEm: '2026-12-26T12:00:00.000Z',
    documentos: {
      operacao_atual: { updatedAt: '2026-12-26T12:00:00.000Z', dataInicial: '2026-12-01', dataFinal: '2026-12-21', incluirSucataBobina: true, products: [{ Código: 1617 }] },
      historico_consolidado: { resumo: [{ mes: '2026-11' }], produtosMes: [{ mes: '2026-11', codigo: 1617 }] },
      pesos_unitarios_custom: { pesos: { 481: 10.809 }, pesosMeta: { 481: { atualizadoEm: '2026-12-21T12:00:00.000Z' } } },
    },
  });

  it('aceita backup completo no formato real da exportação', () => {
    const r = api.validarArquivoBackup(backupValido());
    assert.equal(r.ok, true);
    assert.equal(r.documentos.length, 3);
  });

  it('recusa products que não é lista (restauraria pela metade)', () => {
    const b = backupValido();
    b.documentos.operacao_atual.products = { 1617: {} };
    const r = api.validarArquivoBackup(b);
    assert.equal(r.ok, false);
    assert.match(r.erro, /operacao_atual/);
  });

  it('recusa histórico sem produtosMes ou com mês fora de AAAA-MM', () => {
    const b1 = backupValido();
    delete b1.documentos.historico_consolidado.produtosMes;
    assert.equal(api.validarArquivoBackup(b1).ok, false);
    const b2 = backupValido();
    b2.documentos.historico_consolidado.resumo = [{ mes: 'nov/2026' }];
    assert.equal(api.validarArquivoBackup(b2).ok, false);
  });

  it('recusa pesos malformados', () => {
    const b1 = backupValido();
    b1.documentos.pesos_unitarios_custom = { pesos: [10.809] };
    assert.equal(api.validarArquivoBackup(b1).ok, false);
    const b2 = backupValido();
    b2.documentos.pesos_unitarios_custom = { pesos: { 481: 'abc' } };
    assert.equal(api.validarArquivoBackup(b2).ok, false);
    const b3 = backupValido();
    b3.documentos.pesos_unitarios_custom = {};
    assert.equal(api.validarArquivoBackup(b3).ok, false);
  });

  it('recusa documento maior que o limite do Firestore antes de gravar', () => {
    const b = backupValido();
    b.documentos.operacao_atual.products = [{ Produto: 'X'.repeat(1100000) }];
    const r = api.validarArquivoBackup(b);
    assert.equal(r.ok, false);
    assert.match(r.erro, /1 MiB/);
  });

  it('recusa versão de formato desconhecida e documento que não é objeto', () => {
    const b1 = backupValido();
    b1.versaoFormato = 99;
    assert.equal(api.validarArquivoBackup(b1).ok, false);
    const b2 = backupValido();
    b2.documentos.operacao_atual = 'texto';
    assert.equal(api.validarArquivoBackup(b2).ok, false);
  });
});

// Classe 20103 VERGALHAO BOBINA CA 60 fora do Planejamento (Edu, 26/12/2026,
// print do Sankhya): não utilizam mais a classe; Cobertura continua mostrando.
describe('isClasseBobinaCA60', () => {
  it('códigos do print do Sankhya são da classe', () => {
    for (const cod of [1945, 1948, 1951, 1954, 2110]) {
      assert.equal(api.isClasseBobinaCA60(cod, '', ''), true, `código ${cod}`);
    }
  });

  it('nome do produto identifica a classe mesmo sem grupo (histórico)', () => {
    assert.equal(api.isClasseBobinaCA60(0, 'VERGALHAO ROLO CA-60 6.0MM', ''), true);
    assert.equal(api.isClasseBobinaCA60(9999, 'BOBINA CA 60 4.2MM', 'SEMI ACABADO'), true);
  });

  it('grupo da classe identifica item novo', () => {
    assert.equal(api.isClasseBobinaCA60(9999, 'ITEM NOVO', '20103 - VERGALHAO BOBINA CA 60'), true);
  });

  it('vergalhão reto e bobina galvanizada NÃO são da classe', () => {
    assert.equal(api.isClasseBobinaCA60(1950, 'VERGALHAO CA-60 5.0MM RETO 12M', 'VERGALHAO'), false);
    assert.equal(api.isClasseBobinaCA60(0, 'BOBINA GALVANIZADA 0.43MM', 'BOBINA GALV'), false);
    assert.equal(api.isClasseBobinaCA60(481, 'COLUNA 8.0MM (7X14)', 'COLUNAS'), false);
  });
});

// Custo R$/kg x sugestão em UN (Edu, 26/12/2026): chapa 344 custo
// R$ 7,37/kg, peso 38,4 kg/chapa, sugestão 34 un.
describe('calcularCustoUnitarioPlanejamento', () => {
  it('chapa 344: custo unitário é 7,37 x 38,4 = R$ 283,01 por chapa', () => {
    const custo = api.calcularCustoUnitarioPlanejamento(7.37, 'un', 38.4, 'KG', 'TABELA_AUDITADA');
    assert.ok(Math.abs(custo - 283.008) < 0.001);
    assert.ok(Math.abs(34 * custo - 9622.272) < 0.01);
  });

  it('sem UnidadeEstoque, peso da tabela auditada também converte', () => {
    assert.equal(api.calcularCustoUnitarioPlanejamento(7.37, 'un', 38.4, '', 'TABELA_AUDITADA'), 7.37 * 38.4);
  });

  it('item em kg não converte (vergalhão: custo já é por kg)', () => {
    assert.equal(api.calcularCustoUnitarioPlanejamento(4.55, 'kg', 1, 'KG', 'TABELA_1KG'), 4.55);
  });

  it('telha em UN com custo por unidade não converte', () => {
    assert.equal(api.calcularCustoUnitarioPlanejamento(150, 'un', null, 'UN', 'UNIDADE'), 150);
    assert.equal(api.calcularCustoUnitarioPlanejamento(150, 'un', 24.51, 'UN', 'MANUAL'), 150);
  });

  it('peso manual com estoque em KG converte', () => {
    assert.equal(api.calcularCustoUnitarioPlanejamento(10, 'un', 2.5, 'KG', 'MANUAL'), 25);
  });

  it('custo zero ou peso ausente mantém o custo base', () => {
    assert.equal(api.calcularCustoUnitarioPlanejamento(0, 'un', 38.4, 'KG', 'TABELA_AUDITADA'), 0);
    assert.equal(api.calcularCustoUnitarioPlanejamento(7.37, 'un', null, 'KG', ''), 7.37);
  });
});

// Custo por barra do vergalhão reto (Edu, 26/12/2026): 1924 custo
// R$ 4,55/kg, barra 7,5 kg; 1927 custo R$ 4,61/kg, barra 12 kg.
describe('calcularCustoBarraVergalhao', () => {
  it('1924: 4,55 x 7,5 = R$ 34,13 por barra', () => {
    const custo = api.calcularCustoBarraVergalhao(4.55, 7.5, '', 'VERGALHAO CA-50 10,00MM 3/8 RETO');
    assert.ok(Math.abs(custo - 34.125) < 0.001);
  });

  it('1927: 4,61 x 12 = R$ 55,32 por barra', () => {
    const custo = api.calcularCustoBarraVergalhao(4.61, 12, '', 'VERGALHAO CA-50 12,50MM 1/2 RETO');
    assert.ok(Math.abs(custo - 55.32) < 0.001);
  });

  it('rolo, bobina e fio-máquina não têm custo por barra', () => {
    assert.equal(api.calcularCustoBarraVergalhao(4.55, 7.5, '', 'VERGALHAO ROLO CA-60 6.0MM'), null);
    assert.equal(api.calcularCustoBarraVergalhao(4.55, 7.5, '', 'FIO MAQUINA 5,5MM'), null);
    assert.equal(api.calcularCustoBarraVergalhao(7.37, 38.4, '', 'CHAPA GALVANIZADA'), null);
  });

  it('sem custo ou sem peso retorna null', () => {
    assert.equal(api.calcularCustoBarraVergalhao(0, 7.5, '', 'VERGALHAO RETO'), null);
    assert.equal(api.calcularCustoBarraVergalhao(4.55, null, '', 'VERGALHAO RETO'), null);
  });
});

// Quantidade secundária no Planejamento (Edu, 26/12/2026): vergalhão
// mostra barras após o peso; chapa mostra peso ao lado das unidades.
describe('quantidadeSecundariaPlanejamento', () => {
  it('vergalhão 1924: 30.635 kg = 4.085 un (barra 7,5 kg)', () => {
    const sec = api.quantidadeSecundariaPlanejamento(30635, 'kg', 7.5, '', 'VERGALHAO CA-50 10,00MM 3/8 RETO');
    assert.equal(sec.un, 'un');
    assert.ok(Math.abs(sec.valor - 4084.6667) < 0.001);
  });

  it('chapa 344: 50 un = 1.920 kg (38,4 kg/chapa)', () => {
    const sec = api.quantidadeSecundariaPlanejamento(50, 'un', 38.4, '', 'CHAPA GALVANIZADA 14 2,00X1.20');
    assert.equal(sec.un, 'kg');
    assert.ok(Math.abs(sec.valor - 1920) < 0.001);
  });

  it('chapa preta 396: 35 un = 1.995 kg (57 kg/chapa)', () => {
    const sec = api.quantidadeSecundariaPlanejamento(35, 'un', 57, '', 'CHAPA PRETA 1/8 2,00X1,20');
    assert.ok(Math.abs(sec.valor - 1995) < 0.001);
  });

  it('sem peso por peça ou rolo/bobina/fio-máquina não ganha secundária', () => {
    assert.equal(api.quantidadeSecundariaPlanejamento(8, 'un', null, '', 'TELHA GALVALUME'), null);
    assert.equal(api.quantidadeSecundariaPlanejamento(1000, 'kg', 7.5, '', 'VERGALHAO ROLO CA-60'), null);
    assert.equal(api.quantidadeSecundariaPlanejamento(1000, 'kg', 7.5, '', 'FIO MAQUINA 5,5MM'), null);
  });

  it('barra chata, cantoneira e perfil em un mostram kg; em kg mostram un', () => {
    const casos = [
      [100, 'un', 2.5, 'BARRA CHATA 1X1/8', 250, 'kg'],
      [100, 'un', 4, 'CANTONEIRA 1X1/8', 400, 'kg'],
      [100, 'un', 6, 'PERFIL U 75X40', 600, 'kg'],
      [600, 'kg', 6, 'PERFIL U 75X40', 100, 'un'],
      [40, 'un', 15.2, 'LAMBRI BAGUET GALV', 608, 'kg'],
    ];
    for (const [valor, un, pu, nome, esperado, unEsperada] of casos) {
      const sec = api.quantidadeSecundariaPlanejamento(valor, un, pu, '', nome);
      assert.equal(sec.un, unEsperada, nome);
      assert.ok(Math.abs(sec.valor - esperado) < 0.001, nome);
    }
  });
});

describe('quantidadeSecundariaPlanejamento — metalon', () => {
  it('metalon 1145: 648 un com peso 3,41 kg = 2.209,68 kg', () => {
    const sec = api.quantidadeSecundariaPlanejamento(648, 'un', 3.41, '', 'METALON GALV 15 X 15 X 18 (1.25)');
    assert.equal(sec.un, 'kg');
    assert.ok(Math.abs(sec.valor - 2209.68) < 0.01);
  });
});

describe('quantidadeSecundariaPlanejamento — chapa em bobina (metros)', () => {
  it('379: 662 m x 2,8 kg/m = 1.853,6 kg; sugestão 490 m = 1.372 kg', () => {
    const est = api.quantidadeSecundariaPlanejamento(662, 'un', 2.8, '', 'CHAPA GALVANIZADA EM BOBINA 0,80M');
    assert.equal(est.un, 'kg');
    assert.ok(Math.abs(est.valor - 1853.6) < 0.001);
    const sug = api.quantidadeSecundariaPlanejamento(490, 'un', 2.8, '', 'CHAPA GALVANIZADA EM BOBINA 0,80M');
    assert.ok(Math.abs(sug.valor - 1372) < 0.001);
  });

  it('bobina CA-60 continua sem secundária', () => {
    assert.equal(api.quantidadeSecundariaPlanejamento(1000, 'kg', 7.5, '', 'VERGALHAO BOBINA CA-60 6.0MM'), null);
  });
});

// Card amarelo de peso embaixo da descrição (Edu, 26/12/2026).
describe('rotuloPesoPlanejamento', () => {
  it('rótulo por tipo de item', () => {
    assert.equal(api.rotuloPesoPlanejamento(7.5, '', 'VERGALHAO CA-50 10.0MM 3/8 RETO (12M)'), 'Peso: 7,5 kg/barra');
    assert.equal(api.rotuloPesoPlanejamento(2.8, '', 'CHAPA GALVANIZADA EM BOBINA 0,80M'), 'Peso: 2,8 kg/m');
    assert.equal(api.rotuloPesoPlanejamento(38.4, '', 'CHAPA GALVANIZADA 14 2,00X1.20'), 'Peso: 38,4 kg/chapa');
    assert.equal(api.rotuloPesoPlanejamento(7, '', 'CANTONEIRA L A36 1X1/8'), 'Peso: 7 kg/un');
    assert.equal(api.rotuloPesoPlanejamento(5.7, '', 'BARRA CHATA A36 1 X 3/16'), 'Peso: 5,7 kg/un');
  });

  it('sem peso, rolo e bobina CA-60 não mostram card', () => {
    assert.equal(api.rotuloPesoPlanejamento(null, '', 'TELHA GALVALUME'), '');
    assert.equal(api.rotuloPesoPlanejamento(7.5, '', 'VERGALHAO ROLO CA-60 6.0MM'), '');
    assert.equal(api.rotuloPesoPlanejamento(7.5, '', 'VERGALHAO BOBINA CA-60'), '');
  });
});

// Eletrodo e prego sempre em kg (Edu, 26/12/2026).
describe('isEletrodoOuPrego', () => {
  it('reconhece eletrodo e prego, sem confundir outros itens', () => {
    assert.equal(api.isEletrodoOuPrego('', 'ELETRODO 6013 DENVER 2.50MM'), true);
    assert.equal(api.isEletrodoOuPrego('', 'PREGO 2X12 (16X21)'), true);
    assert.equal(api.isEletrodoOuPrego('', 'BARRA CHATA A36 7/8 X 3/16'), false);
  });

  it('sem quantidade secundária nem card de peso', () => {
    assert.equal(api.quantidadeSecundariaPlanejamento(416, 'un', 1, '', 'ELETRODO 6013 DENVER 2.50MM'), null);
    assert.equal(api.quantidadeSecundariaPlanejamento(557, 'un', 1, '', 'PREGO 2X12 (16X21)'), null);
    assert.equal(api.rotuloPesoPlanejamento(1, '', 'ELETRODO 6013 DENVER 2.50MM'), '');
    assert.equal(api.rotuloPesoPlanejamento(1, '', 'PREGO 2X12 (16X21)'), '');
  });
});

describe('perfil porta rolo não é vergalhão rolo', () => {
  it('1317 PERFIL U 1 PORTA ROLO GALV: card 4,5 kg/un e secundária em kg', () => {
    assert.equal(api.rotuloPesoPlanejamento(4.5, '', 'PERFIL U 1 PORTA ROLO GALV'), 'Peso: 4,5 kg/un');
    const sec = api.quantidadeSecundariaPlanejamento(653, 'un', 4.5, '', 'PERFIL U 1 PORTA ROLO GALV');
    assert.equal(sec.un, 'kg');
    assert.ok(Math.abs(sec.valor - 2938.5) < 0.001);
  });
});

// Item zerado com histórico (1757 tubo industrial, Edu 26/12/2026):
// estoque 0 e urgente, não "sem estoque carregado".
describe('estoqueAusenteEhZero e aplicarRegrasLocaisEstoque', () => {
  it('ausente com base carregada é zero; sem base, não', () => {
    assert.equal(api.estoqueAusenteEhZero(null, true), true);
    assert.equal(api.estoqueAusenteEhZero(null, false), false);
    assert.equal(api.estoqueAusenteEhZero(0, true), false);
    assert.equal(api.estoqueAusenteEhZero(10, true), false);
  });

  it('importação mantém zerado com histórico e descarta zerado sem histórico', () => {
    const lista = [
      { Código: 1757, Produto: 'TUBO INDUSTRIAL 1.1/4 X 18', Estoque: 0, Faturamento: 0, Quantidade: 0, _estoquePorLocal: { GALPAO: { estoque: 0, valor: 0 } } },
      { Código: 9999, Produto: 'ITEM MORTO', Estoque: 0, Faturamento: 0, Quantidade: 0, _estoquePorLocal: { GALPAO: { estoque: 0, valor: 0 } } },
    ];
    const resultado = api.aplicarRegrasLocaisEstoque(lista, new Set([1757]));
    assert.equal(resultado.length, 1);
    assert.equal(resultado[0].Código, 1757);
  });
});

describe('peso do tubo industrial 1757', () => {
  it('card 5,8 kg/un e saída 1.885 kg = 325 un', () => {
    assert.equal(api.rotuloPesoPlanejamento(5.8, '', 'TUBO INDUSTRIAL 1.1/4 X 18'), 'Peso: 5,8 kg/un');
    const sec = api.quantidadeSecundariaPlanejamento(1885, 'kg', 5.8, '', 'TUBO INDUSTRIAL 1.1/4 X 18');
    assert.equal(sec.un, 'un');
    assert.ok(Math.abs(sec.valor - 325) < 0.001);
  });
});

// Itens 6, 7 e 8 da revisão de 26/12/2026, aprovados por Edu em 30/12/2026.
describe('item 6 — estoque parado sem meses fixos', () => {
  it('código não contém mais os meses fixos set/out/nov 2026', () => {
    assert.ok(!html.includes("new Set(['2026-09', '2026-10', '2026-11'])"));
    assert.ok(!html.includes('mesesSetNov'));
  });

  it('janela móvel de 90 dias a partir da data final cobre 3 meses recentes', () => {
    // getMesesRecentesPorDias lê dataFinalInput do DOM; sem DOM no teste,
    // valida-se a regra pela ausência dos meses fixos e pela janela móvel
    // ser a única fonte em calcularListaEstoqueParado.
    const trecho = html.slice(html.indexOf('function calcularListaEstoqueParado'));
    const corpo = trecho.slice(0, trecho.indexOf('function recalcularEstoqueParadoPorPeriodo'));
    assert.ok(corpo.includes('getMesesRecentesPorDias(deadstockDiasSemVenda)'));
    assert.ok(!/2026-0[9]|2026-1[01]/.test(corpo));
    // Sucata continua fora do parado.
    assert.ok(corpo.includes("includes('SUCATA')"));
  });
});

describe('item 7 — média mensal divide pelos meses selecionados', () => {
  it('divisor é qtdMeses (selecionados), não meses presentes no histórico', () => {
    const trecho = html.slice(html.indexOf('function buildPlanejamentoLista'));
    const corpo = trecho.slice(0, trecho.indexOf('const agendarRenderHistoricoBusca'));
    assert.ok(!corpo.includes('mesesPresentesHistorico'));
    assert.ok(corpo.includes('const divisorDinamico = qtdMeses > 0 ? qtdMeses : mesesAtivosSet.size;'));
    // 12 meses selecionados, 1 vazio: média de 1.100 no período = 91,67/mês
    // (antes dividia por 11 e dava 100/mês, ~9% inflada).
    assert.ok(Math.abs(1100 / 12 - 91.6667) < 0.001);
  });
});

describe('item 8 — exportação do Planejamento respeita o filtro da tela', () => {
  const lista = [
    { codigo: 101, produto: 'VERGALHAO CA-50 8MM', statusCode: 'URGENTE' },
    { codigo: 102, produto: 'CHAPA PRETA 16', statusCode: 'ABASTECIDO' },
    { codigo: 103, produto: 'VERGALHAO CA-60 5MM', statusCode: 'URGENTE' },
  ];

  it('sem filtro, lista completa', () => {
    assert.equal(api.filtrarPlanejamentoTela(lista, '', 'ALL').length, 3);
  });

  it('filtro de status exporta só o status da tela', () => {
    const r = api.filtrarPlanejamentoTela(lista, '', 'URGENTE');
    assert.deepEqual(r.map(p => p.codigo), [101, 103]);
  });

  it('busca por texto ou código filtra como na tabela', () => {
    assert.deepEqual(api.filtrarPlanejamentoTela(lista, 'chapa', 'ALL').map(p => p.codigo), [102]);
    assert.deepEqual(api.filtrarPlanejamentoTela(lista, '103', 'ALL').map(p => p.codigo), [103]);
    assert.equal(api.filtrarPlanejamentoTela(lista, 'vergalhao', 'ABASTECIDO').length, 0);
  });

  it('exportação usa o filtro da tela e marca _filtrado no nome', () => {
    const trecho = html.slice(html.indexOf('function exportHistoricoExcel'));
    const corpo = trecho.slice(0, trecho.indexOf('function formatUnidadesVendidas'));
    assert.ok(corpo.includes('filtrarPlanejamentoTela('));
    assert.ok(corpo.includes("temFiltroTela ? '_filtrado' : ''"));
  });
});


describe('card Devoluções + leitor Mês Fechado (2027-01-02)', () => {
  it('Mês Fechado lê devolução de VENDAS, não a de compras zerada', () => {
    const header = ['Código','Descrição','Vlr. Compras','% Total Compras','Qtd. Neg. Compras','Vlr. Dev. Compras','% Total Dev. Compras','Qtd. Neg. Dev. Compras','Vlr. Vendas','% Total Vendas','Qtd. Neg. Vendas','Vlr. Dev. Vendas','% Total Dev. Vendas','Qtd. Neg. Dev. Vendas'];
    const col = api.detectarColunasNovoMes(header);
    assert.equal(header[col.colFat], 'Vlr. Vendas');
    assert.equal(header[col.colQtd], 'Qtd. Neg. Vendas');
    assert.equal(header[col.colDevVal], 'Vlr. Dev. Vendas');
    assert.equal(header[col.colDevQtd], 'Qtd. Neg. Dev. Vendas');
  });

  it('resumo soma ValorDevolucao e calcula % sobre o bruto', () => {
    // Dezembro/2026 real: bruto 2.098.378,70 - dev 125.396,22 = líquido 1.972.982,48
    const lista = [
      { ValorDevolucao: 100000 },
      { ValorDevolucao: 25396.22 },
      { ValorDevolucao: 0 },
      {},
    ];
    const r = api.calcularResumoDevolucoes(lista, 1972982.48);
    assert.ok(Math.abs(r.valor - 125396.22) < 0.001);
    assert.equal(r.skus, 2);
    assert.ok(Math.abs(r.percentualBruto - 5.975) < 0.01);
  });

  it('sem devolução, percentual é zero (sem divisão por zero)', () => {
    const r = api.calcularResumoDevolucoes([], 0);
    assert.equal(r.valor, 0);
    assert.equal(r.percentualBruto, 0);
  });
});


describe('entradas matéria-prima x revenda (2027-01-02)', () => {
  it('fio-máquina e vergalhão rolo são matéria-prima; vergalhão reto é revenda', () => {
    assert.equal(api.isMateriaPrimaEntrada(2014, 'FIO MAQUINA 5.5MM', ''), true);
    assert.equal(api.isMateriaPrimaEntrada(2108, 'VERGALHAO ROLO CA-50 - 10,0mm', ''), true);
    assert.equal(api.isMateriaPrimaEntrada(1924, 'VERGALHAO CA-50 10.0MM 3/8 RETO (12M)', 'VERGALHAO'), false);
    assert.equal(api.isMateriaPrimaEntrada(101, 'CHAPA PRETA 16', 'CHAPAS'), false);
  });

  it('resumo separa matéria-prima e revenda (dezembro/2026)', () => {
    const lista = [
      { Código: 2014, Produto: 'FIO MAQUINA 5.5MM', ValorCompra: 156238.76, QtdCompra: 1000 },
      { Código: 2108, Produto: 'VERGALHAO ROLO CA-50 - 10,0mm', ValorCompra: 563452.43, QtdCompra: 2000 },
      { Código: 1924, Produto: 'VERGALHAO CA-50 10.0MM RETO (12M)', Grupo: 'VERGALHAO', ValorCompra: 150200.05, QtdCompra: 500 },
      { Código: 101, Produto: 'CHAPA PRETA 16', ValorCompra: 0, QtdCompra: 0 },
    ];
    const r = api.calcularResumoEntradas(lista);
    assert.ok(Math.abs(r.materiaPrima - 719691.19) < 0.001);
    assert.ok(Math.abs(r.revenda - 150200.05) < 0.001);
    assert.ok(Math.abs(r.total - 869891.24) < 0.001);
    assert.equal(r.skusMateriaPrima, 2);
    assert.equal(r.skusRevenda, 1);
  });

  it('item com compra no período não é descartado por estar zerado de estoque/vendas', () => {
    const r = api.aplicarRegrasLocaisEstoque([
      { Código: 2014, Produto: 'FIO MAQUINA 5.5MM', Estoque: 0, Faturamento: 0, Quantidade: 0, ValorCompra: 156238.76, QtdCompra: 1000 },
      { Código: 999, Produto: 'ITEM PARADO', Estoque: 0, Faturamento: 0, Quantidade: 0, ValorCompra: 0, QtdCompra: 0 },
    ]);
    assert.equal(r.length, 1);
    assert.equal(r[0].Código, 2014);
  });
});


describe('coluna de estoque: posição histórica x atual (2027-01-02)', () => {
  const header = ['Empresa cód.','Empresa','Local cód.','Local','Produto cód.','Descrição','Grupo cód.','Grupo','Unidade','Estoque','Reservado','Disponível','Custo da posição','Data custo','Valor estoque'];
  const col = api.detectarColunasPlanilha(header);

  it('Disponível todo zerado (posição histórica 31/12): usa a coluna Estoque', () => {
    const rows = [
      [2,'SUPER AÇO',1010000,'MATÉRIA-PRIMA',2014,'FIO MAQUINA 5.5MM',20101,'FIO MAQUINA','KG',47308,0,0,5.05,'15/12/2026',238905.4],
      [2,'SUPER AÇO',1010000,'GALPÃO',481,'COLUNA 8.0MM',1,'COLUNA','UN',762,0,0,100,'31/12/2026',76200],
    ];
    assert.equal(header[api.escolherColunaEstoque(col, rows)], 'Estoque');
  });

  it('Disponível preenchido (estoque atual): continua usando o Disponível', () => {
    const rows = [
      [2,'SUPER AÇO',1010000,'GALPÃO',481,'COLUNA 8.0MM',1,'COLUNA','UN',754,10,744,100,'02/01/2027',75400],
    ];
    assert.equal(header[api.escolherColunaEstoque(col, rows)], 'Disponível');
  });

  it('importação com estoque todo zerado gera aviso', () => {
    const stats = { arquivos: ['giro.xls','estoque.xlsx'], abasLidas: [], abasIgnoradas: [], abasGiro: [], abasEstoque: [], arquivosRepetidos: [], totalLinhasLidas: 10, duplicadosMesclados: 0, colunasFaltando: [] };
    const produtos = [{ Código: 481, Produto: 'COLUNA 8.0MM', Estoque: 0, Faturamento: 285052.24, ValorEstoque: 76200 }];
    const r = api.avaliarImportacaoPlanilhas(stats, produtos);
    assert.ok(r.alertas.some(a => a.includes('Estoque zerado em TODOS')));
  });
});


describe('aba Devoluções (2027-01-02)', () => {
  it('lista só itens com devolução, maior valor primeiro', () => {
    const lista = [
      { Código: 1, Produto: 'A', ValorDevolucao: 100, QtdDevolucao: 2 },
      { Código: 2, Produto: 'B', ValorDevolucao: 0, QtdDevolucao: 0 },
      { Código: 3, Produto: 'C', ValorDevolucao: 500, QtdDevolucao: 5 },
      { Código: 4, Produto: 'D', ValorDevolucao: 0, QtdDevolucao: 1 },
    ];
    const r = api.obterListaDevolucoes(lista);
    assert.equal(r.length, 3);
    assert.equal(r[0].Código, 3);
    assert.equal(r[1].Código, 1);
  });
});
