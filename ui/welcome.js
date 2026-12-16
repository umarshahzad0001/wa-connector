const $ = (id) => document.getElementById(id);
$('agree').addEventListener('change', () => { $('go').disabled = !$('agree').checked; });
$('go').onclick = () => window.wac.call('welcome.accept');
$('quit').onclick = () => window.wac.call('welcome.decline');
