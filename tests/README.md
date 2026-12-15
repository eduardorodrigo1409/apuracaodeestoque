# Testes dos cálculos do painel

Testes automatizados dos cálculos críticos do `index.html` (leitura de
números da planilha, classificação de itens, regras de peso/estoque em kg e
dias úteis/feriados).

## Como rodar

Requer apenas Node.js (sem instalar nada). Na raiz do repositório:

```bash
node --test
```

Ou só este arquivo:

```bash
node --test tests/calculos.test.mjs
```

## Como funciona

O painel é um `index.html` único e os testes **não alteram** esse arquivo:
eles leem o HTML, extraem pelo nome as funções puras de cálculo (e as
constantes de que elas dependem) e as executam num contexto isolado, sem
navegador e sem Firebase.

São testes de **caracterização**: registram o comportamento atual dos
cálculos. Se uma atualização mudar um resultado, o teste correspondente
quebra e mostra o que mudou — aí é só confirmar se a mudança foi intencional
e atualizar a expectativa.

Casos marcados com `SUSPEITO:` no arquivo de teste registram comportamentos
que parecem estranhos (mas são os de hoje), para decisão consciente antes de
qualquer correção.
