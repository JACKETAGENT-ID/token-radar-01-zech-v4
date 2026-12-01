/* Token Launch Radar — ledger dashboard. Renders window.RADAR (data.js), no network. */
(function () {
  'use strict';
  var R = window.RADAR;
  if (!R) { document.body.textContent = 'No radar data.'; return; }

  var state = { tab: 'board', category: 'All', query: '', sort: 'rank' };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + n;
  }
  function pct(n) {
    if (n === null || n === undefined) return '—';
    var v = (n * 100).toFixed(1) + '%';
    return n >= 0 ? '+' + v : v;
  }
  function growthCell(n) {
    if (n === null || n === undefined) return '<td class="num">—</td>';
    var cls = n >= 0 ? 'pos' : 'neg';
    return '<td class="num ' + cls + '">' + pct(n / 100) + '</td>';
  }
  function ageText(days) {
    if (days === null || days === undefined) return '—';
    if (days < 30) return days + 'd';
    if (days < 365) return Math.round(days / 30) + 'mo';
    return (days / 365).toFixed(1) + 'y';
  }

  /* ---- header facts + validation chips ---- */
  $('facts').innerHTML =
    '<dt>Board rows</dt><dd>' + R.board_size + '</dd>' +
    '<dt>Watchlist</dt><dd>' + R.watchlist_size + ' covered</dd>' +
    '<dt>Early finds</dt><dd>' + R.early_size + '</dd>' +
    '<dt>Snapshot</dt><dd>' + esc(R.as_of) + '</dd>';
  var v = R.validation;
  $('validation-chips').innerHTML =
    '<span class="vchip">Model ' + esc(R.model_version) + '</span>' +
    '<span class="vchip">LOO median error ' + v.looMedianAbsLogErr + ' dex (n=' + v.looN + ')</span>' +
    '<span class="vchip">' + Math.round(v.looWithin2x * 100) + '% of peers predicted within 2&times;</span>' +
    '<span class="vchip">Walk-forward median error ' + v.wfMedianAbsLogErr + ' dex (n=' + v.wfN + ')</span>' +
    '<span class="vchip">Global fit R&sup2; ' + v.globalR2 + '</span>';
  $('model-version').textContent = R.model_version;
  $('as-of').textContent = R.as_of;
  $('curve-line').textContent = 'Global curve: log10(mcap) = ' + R.curves.global.intercept.toFixed(3) +
    ' + ' + R.curves.global.slope.toFixed(3) + ' · log10(TVL), fitted on ' + R.curves.global.peers +
    ' traded peers (R² ' + R.curves.global.r2.toFixed(3) + ').';
  $('validation').innerHTML =
    '<dt>Leave-one-out, median |log10 err|</dt><dd>' + v.looMedianAbsLogErr + '</dd>' +
    '<dt>Leave-one-out, median MAPE</dt><dd>' + (v.looMape * 100).toFixed(1) + '%</dd>' +
    '<dt>Peers predicted within 2&times;</dt><dd>' + (v.looWithin2x * 100).toFixed(0) + '%</dd>' +
    '<dt>Walk-forward, median |log10 err|</dt><dd>' + v.wfMedianAbsLogErr + '</dd>' +
    '<dt>Walk-forward, median MAPE</dt><dd>' + (v.wfMape * 100).toFixed(1) + '%</dd>' +
    '<dt>Traded peers used</dt><dd>' + v.peers + '</dd>';

  /* ---- top movers ---- */
  $('movers').innerHTML = R.movers.map(function (m) {
    return '<li data-slug="' + esc(m.slug) + '"><span class="m-name">' + esc(m.name) +
      '</span><span class="m-growth">' + pct(m.change_7d / 100) + '</span>' +
      '<span class="m-tvl">TVL ' + money(m.tvl_usd) + '</span></li>';
  }).join('');

  /* ---- category chips ---- */
  var chipHtml = '<button type="button" class="fchip active" data-cat="All">All categories</button>';
  R.categories.forEach(function (c) {
    chipHtml += '<button type="button" class="fchip" data-cat="' + esc(c) + '">' + esc(c) + '</button>';
  });
  $('chips').innerHTML = chipHtml;

  function chainsShort(chains) {
    if (chains.length === 0) return '—';
    if (chains.length <= 2) return esc(chains.join(', '));
    return esc(chains.slice(0, 2).join(', ')) + ' +' + (chains.length - 2);
  }
  function filteredRows() {
    var rows = R.rows.filter(function (r) {
      if (state.category !== 'All' && r.category !== state.category) return false;
      if (state.query) {
        var q = state.query.toLowerCase();
        if (r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      }
      return true;
    });
    var key = state.sort;
    rows = rows.slice().sort(function (a, b) {
      if (key === 'implied') return b.implied_value_usd - a.implied_value_usd;
      if (key === 'tvl') return b.tvl_usd - a.tvl_usd;
      if (key === 'growth') return (b.change_7d === null ? -Infinity : b.change_7d) - (a.change_7d === null ? -Infinity : a.change_7d);
      if (key === 'readiness') return b.readiness - a.readiness;
      return a.rank - b.rank;
    });
    return rows;
  }

  function renderBoard() {
    var rows = filteredRows();
    $('count').textContent = rows.length + ' of ' + R.rows.length + ' pre-token protocols' +
      (state.category !== 'All' ? ' · ' + state.category : '') + '.';
    $('rows').innerHTML = rows.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '">' +
        '<td class="num"><span class="rank-badge">' + r.rank + '</span></td>' +
        '<td><strong>' + esc(r.name) + '</strong><br><span class="sub">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + chainsShort(r.chains) + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        growthCell(r.change_7d) +
        '<td class="num">' + ageText(r.age_days) + '</td>' +
        '<td class="num">' + money(r.fitted_value_usd) + '</td>' +
        '<td class="num"><span class="ready-bar"><i style="width:' + Math.round(r.readiness * 100) + '%"></i></span>' + r.readiness.toFixed(2) + '</td>' +
        '<td class="num implied">' + money(r.implied_value_usd) +
        '<span class="interval">' + money(r.interval_lo_usd) + ' – ' + money(r.interval_hi_usd) + '</span></td>' +
        '</tr>';
    }).join('');
  }

  function renderLive() {
    $('live-rows').innerHTML = R.live.map(function (p) {
      return '<tr data-slug="' + esc(p.slug) + '">' +
        '<td><strong>' + esc(p.name) + '</strong><br><span class="sub">' + esc(p.slug) + '</span></td>' +
        '<td>' + esc(p.category || '—') + '</td>' +
        '<td>' + chainsShort(p.chains) + '</td>' +
        '<td class="num">' + money(p.tvl_usd) + '</td>' +
        '<td class="num">' + (p.mcap_usd ? money(p.mcap_usd) : '—') + '</td>' +
        growthCell(p.change_7d) +
        '<td>Trades already — market value, not a model claim.</td>' +
        '</tr>';
    }).join('');
  }

  function setTab(tab) {
    state.tab = tab;
    $('tab-board').classList.toggle('active', tab === 'board');
    $('tab-live').classList.toggle('active', tab === 'live');
    $('board').hidden = tab !== 'board';
    $('live-table').hidden = tab !== 'live';
    $('chips').style.display = tab === 'board' ? '' : 'none';
    $('count').textContent = tab === 'live'
      ? R.live.length + ' largest traded protocols, by market cap — kept apart from the ranked board.'
      : '';
    if (tab === 'board') renderBoard();
    else renderLive();
  }

  /* ---- detail drawer ---- */
  function openDetail(slug) {
    var r = null;
    for (var i = 0; i < R.rows.length; i++) if (R.rows[i].slug === slug) { r = R.rows[i]; break; }
    var body = $('drawer-body');
    if (!r) { body.innerHTML = '<h2>Not on the board</h2><p>This protocol records a token, so it sits in the traded set, not the ranked board.</p>'; }
    else {
      var steps = r.farm_steps.map(function (s) {
        var m = s.match(/^(.*?) Cost: (.*?)\. Time: (.*?)\.?$/);
        if (!m) return '<li>' + esc(s) + '</li>';
        return '<li>' + esc(m[1]) + ' <b>Cost:</b> ' + esc(m[2]) + '. <b>Time:</b> ' + esc(m[3]) + '.</li>';
      }).join('');
      body.innerHTML =
        '<h2>' + esc(r.name) + '</h2>' +
        '<p class="d-sub">Rank ' + r.rank + ' &middot; ' + esc(r.category || 'uncategorised') + ' &middot; ' + esc(r.chains.join(', ')) +
        ' &middot; listed ' + esc(r.listed_at || 'unknown date') + '</p>' +
        '<dl class="d-grid">' +
        '<div><dt>Implied value</dt><dd>' + money(r.implied_value_usd) + '<small>bootstrap 10–90% ' + money(r.interval_lo_usd) + ' – ' + money(r.interval_hi_usd) + '</small></dd></div>' +
        '<div><dt>Fitted value</dt><dd>' + money(r.fitted_value_usd) + '<small>curve ' + esc(r.curve_group) + '</small></dd></div>' +
        '<div><dt>TVL</dt><dd>' + money(r.tvl_usd) + '</dd></div>' +
        '<div><dt>7-day growth</dt><dd>' + (r.change_7d === null ? '—' : pct(r.change_7d / 100)) + '</dd></div>' +
        '<div><dt>Readiness</dt><dd>' + r.readiness.toFixed(2) + '<small>tenure &times; momentum &times; category launch rate</small></dd></div>' +
        '<div><dt>Age with no token</dt><dd>' + ageText(r.age_days) + '</dd></div>' +
        '</dl>' +
        '<p class="d-formula">Expected value = fitted value &times; readiness = ' + money(r.fitted_value_usd) +
        ' &times; ' + r.readiness.toFixed(2) + ' = ' + money(r.implied_value_usd) + '. ' +
        'The fitted value comes from the traded-peer curve ' + esc(r.curve_group) +
        '; the interval is 200 bootstrap refits of that group.</p>' +
        '<h3>Farm plan — costed</h3><ol class="farm">' + steps + '</ol>' +
        '<p class="caveat">This protocol records no token in the snapshot. That is not proof it has none, and no farm plan guarantees an airdrop.</p>';
    }
    $('drawer').hidden = false;
    var trs = document.querySelectorAll('#rows tr');
    for (var j = 0; j < trs.length; j++) trs[j].classList.toggle('selected', trs[j].getAttribute('data-slug') === slug);
  }
  function closeDetail() { $('drawer').hidden = true; }

  /* ---- events ---- */
  $('rows').addEventListener('click', function (e) {
    var tr = e.target.closest('tr');
    if (tr) openDetail(tr.getAttribute('data-slug'));
  });
  $('movers').addEventListener('click', function (e) {
    var li = e.target.closest('li');
    if (li) openDetail(li.getAttribute('data-slug'));
  });
  $('chips').addEventListener('click', function (e) {
    var b = e.target.closest('.fchip');
    if (!b) return;
    state.category = b.getAttribute('data-cat');
    var all = document.querySelectorAll('.fchip');
    for (var i = 0; i < all.length; i++) all[i].classList.toggle('active', all[i] === b);
    renderBoard();
  });
  $('search').addEventListener('input', function (e) { state.query = e.target.value.trim(); renderBoard(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; renderBoard(); });
  $('tab-board').addEventListener('click', function () { setTab('board'); });
  $('tab-live').addEventListener('click', function () { setTab('live'); });
  $('drawer-close').addEventListener('click', closeDetail);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDetail(); });

  /* ---- hash deep-links for screenshots: #detail=<slug>, #filter=<category>, #view=live ---- */
  function applyHash() {
    var h = window.location.hash.slice(1);
    if (!h) return;
    var parts = h.split('&');
    for (var i = 0; i < parts.length; i++) {
      var kv = parts[i].split('=');
      var k = kv[0], v2 = decodeURIComponent(kv[1] || '');
      if (k === 'filter' && v2) {
        state.category = v2;
        var all = document.querySelectorAll('.fchip');
        for (var j = 0; j < all.length; j++) all[j].classList.toggle('active', all[j].getAttribute('data-cat') === v2);
        renderBoard();
      }
      if (k === 'view' && v2 === 'live') setTab('live');
      if (k === 'detail' && v2) openDetail(v2);
    }
  }

  renderBoard();
  applyHash();
})();
