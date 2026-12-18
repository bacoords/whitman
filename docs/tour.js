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
  if (updateURL) history.replaceState(null, '', tabs[index].hash);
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
