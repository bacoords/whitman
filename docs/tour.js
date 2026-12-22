const themeSwitch = document.querySelector('.theme-switch input');
const previews = Array.from(document.querySelectorAll('[data-dark]'), link => ({
  link, image: link.querySelector('img'), light: link.getAttribute('href'), dark: link.dataset.dark,
}));

function applyTheme(theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  themeSwitch.checked = theme === 'dark';
  const paper = getComputedStyle(root).getPropertyValue('--paper').trim();
  if (paper) document.querySelector('meta[name="theme-color"]').content = paper;
  else {
    // WebKit can run the deferred script before the stylesheet is ready.
    window.addEventListener('load', () => applyTheme(root.dataset.theme), { once: true });
  }
  for (const preview of previews) {
    const url = themeSwitch.checked ? preview.dark : preview.light;
    preview.link.href = url;
    preview.image.src = url;
  }
}

applyTheme(document.documentElement.dataset.theme);
themeSwitch.parentElement.hidden = false;
themeSwitch.addEventListener('change', () => {
  preference = themeSwitch.checked ? 'dark' : 'light';
  applyTheme(preference);
  try { localStorage.setItem('whitman:site-theme', preference); } catch {}
});
systemDark.addEventListener('change', event => {
  if (!preference) applyTheme(event.matches ? 'dark' : 'light');
});

// Without JavaScript the feature links jump to each section.
const tablist = document.querySelector('.tour-tabs');
const tabs = Array.from(tablist.querySelectorAll('a'));
const panels = tabs.map(tab => document.getElementById(tab.hash.slice(1)));

function selectTab(index, updateURL = false) {
  tabs.forEach((tab, i) => {
    const selected = i === index;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    panels[i].hidden = !selected;
  });
  if (updateURL && location.hash !== tabs[index].hash) {
    // WebKit can throttle history changes while an arrow key is held down.
    // Keep moving focus even if the URL can't follow the selected panel.
    try { history.replaceState(null, '', tabs[index].hash); }
    catch (error) { if (error.name !== 'SecurityError') throw error; }
  }
}

tablist.setAttribute('role', 'tablist');
tablist.setAttribute('aria-orientation', 'vertical');
tabs.forEach((tab, index) => {
  const panel = panels[index];
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', panel.id);
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', tab.id);
  // Keep the full-size preview in the tab order in Safari, too.
  panel.querySelector('a').tabIndex = 0;
  tab.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    selectTab(index, true);
  });
  tab.addEventListener('keydown', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    let next = index;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else if (event.key !== ' ') return;
    event.preventDefault();
    selectTab(next, true);
    tabs[next].focus();
  });
});

function showLinkedFeature() {
  const index = tabs.findIndex(tab => tab.hash === location.hash);
  if (index >= 0) {
    selectTab(index);
    tablist.scrollIntoView({ block: 'start' });
  }
}

selectTab(0);
showLinkedFeature();
window.addEventListener('hashchange', showLinkedFeature);
