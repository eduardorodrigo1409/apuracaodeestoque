# Gestão de Compras, Estoque & Reposição — Grupo Superaço

Painel web de apuração de estoque, compras e reposição, alimentado por planilhas
exportadas do Sankhya. Publicado em:
<https://eduardorodrigo1409.github.io/apuracaodeestoque/>

## Como funciona

- **Um único arquivo:** todo o painel (HTML, CSS e JavaScript) vive em
  `index.html`. Não há build: o GitHub Pages serve o arquivo direto.
- **Bibliotecas por CDN, com versão fixa:** Tailwind CSS 3.4.17, Chart.js
  4.4.7, SheetJS (leitura de planilhas), html2pdf e Firebase 10.12.2
  (Auth + Firestore, builds compat).
- **Dados na nuvem:** projeto Firebase `dashboard-245b9`, coleção
  `dashboard_superaco`, com os documentos:
  - `operacao_atual` — produtos da operação carregada (estoque e giro atual)
  - `historico_consolidado` — resumo e produtos por mês fechado
  - `pesos_unitarios_custom` — pesos unitários ajustados manualmente
  - `operacao_atual_backup` e `historico_consolidado_backup` — cópia da
    versão anterior, gravada automaticamente antes de cada sobrescrita;
    além dela, uma versão datada por dia
    (`<documento>_backup_AAAA-MM-DD`), mantendo os últimos 7 dias
- **Tamanho dos documentos:** o painel mede cada documento ao carregar/salvar
  (passe o mouse sobre o selo "Firebase Sincronizado" para ver) e avisa em
  tela se passar de 85% do limite de ~1 MiB por documento do Firestore.

## Acesso e segurança

- Login com Google (Firebase Authentication), liberado apenas para o e-mail
  autorizado definido em `EMAIL_AUTORIZADO` no `index.html`. Outra conta é
  recusada e deslogada na hora.
- As regras do Firestore só permitem `get`, `create` e `update` nos cinco
  documentos acima, e somente para esse e-mail logado e verificado.
  Listagem, exclusão e qualquer outra coleção estão bloqueadas.
- O domínio `eduardorodrigo1409.github.io` está autorizado no Firebase
  Authentication. Se o painel mudar de endereço, autorize o novo domínio em
  Authentication → Configurações → Domínios autorizados, senão o login falha
  com erro de domínio não autorizado.

## Testes

Os cálculos críticos (leitura de números da planilha, peso unitário, estoque
efetivo, matéria-prima, uso/consumo, fabricação própria, dias úteis e
feriados) têm testes automatizados em `tests/`:

```bash
node --test
```

Não precisa instalar nada. Rode antes de publicar qualquer mudança de lógica.

## Regra de manutenção

**Nunca alterar layout, cores, botões ou formatos do painel** sem aprovação
explícita do Edu. Melhorias devem ser só de lógica, segurança e testes.
Exceções já aprovadas: a tela de login e o botão "Sair", ambos nas mesmas
cores e estilo do painel.
