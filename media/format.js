(function () {
  'use strict';

  function element(tag, className, value) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  function inline(parent, value) {
    // Consume complete constructs only: unfinished streamed Markdown stays readable.
    var pattern = /(`+)([^`\n]+?)\1|\*\*([^\n]+?)\*\*|__([^\n]+?)__|(!?)\[([^\]\n]+)\]\(([^\s)]+)\)/g;
    var offset = 0, match;
    while ((match = pattern.exec(value))) {
      parent.appendChild(document.createTextNode(value.slice(offset, match.index)));
      if (match[1]) parent.appendChild(element('code', '', match[2]));
      else if (match[3] || match[4]) parent.appendChild(element('strong', '', match[3] || match[4]));
      else {
        var href = match[7], safe = false;
        try {
          var url = new URL(href);
          safe = url.protocol === 'http:' || url.protocol === 'https:';
        } catch (_) { /* Keep malformed targets as plain text. */ }
        if (!match[5] && safe) {
          var link = element('a', '', match[6]);
          link.href = href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          parent.appendChild(link);
        } else parent.appendChild(document.createTextNode(match[0]));
      }
      offset = pattern.lastIndex;
    }
    parent.appendChild(document.createTextNode(value.slice(offset)));
  }

  function cells(line) {
    var value = line.trim();
    if (value[0] === '|') value = value.slice(1);
    if (value[value.length - 1] === '|') value = value.slice(0, -1);
    return value.split(/(?<!\\)\|/).map(function (cell) { return cell.trim().replace(/\\\|/g, '|'); });
  }

  function tableStart(lines, index) {
    return index + 1 < lines.length && lines[index].includes('|') &&
      cells(lines[index + 1]).every(function (cell) { return /^:?-{3,}:?$/.test(cell); }) &&
      cells(lines[index]).length === cells(lines[index + 1]).length;
  }

  function blockStart(lines, index) {
    return /^\s*$/.test(lines[index]) || /^\s{0,3}(`{3,}|~{3,})/.test(lines[index]) ||
      /^\s{0,3}#{1,6}\s+/.test(lines[index]) || /^\s*([-+*]|\d+[.)])\s+/.test(lines[index]) || tableStart(lines, index);
  }

  window.renderGeminiText = function (container, text) {
    var fragment = document.createDocumentFragment();
    var lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    var i = 0;
    while (i < lines.length) {
      if (!lines[i].trim()) { i++; continue; }
      var fence = lines[i].match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
      if (fence) {
        var marker = fence[1], language = fence[2].trim(), content = [];
        i++;
        while (i < lines.length && !new RegExp('^\\s{0,3}' + marker[0] + '{' + marker.length + ',}\\s*$').test(lines[i])) content.push(lines[i++]);
        if (i < lines.length) i++;
        var block = element('div', 'code-block');
        var bar = element('div', 'code-bar');
        bar.appendChild(element('span', '', language || 'コード'));
        var copy = element('button', 'copy', 'コピー');
        copy.type = 'button';
        copy.setAttribute('aria-label', 'コードをコピー');
        (function (button, codeText) {
          button.addEventListener('click', function () {
            if (!navigator.clipboard || !navigator.clipboard.writeText) { button.textContent = 'コピー不可'; return; }
            navigator.clipboard.writeText(codeText).then(function () { button.textContent = 'コピー済み'; }, function () { button.textContent = 'コピー失敗'; });
          });
        })(copy, content.join('\n'));
        bar.appendChild(copy);
        block.appendChild(bar);
        var pre = element('pre');
        pre.appendChild(element('code', '', content.join('\n')));
        block.appendChild(pre);
        fragment.appendChild(block);
        continue;
      }
      if (tableStart(lines, i)) {
        var wrap = element('div', 'table-wrap'), table = element('table'), head = element('thead'), row = element('tr');
        var headers = cells(lines[i]), rules = cells(lines[i + 1]);
        headers.forEach(function (value, index) {
          var th = element('th');
          th.scope = 'col';
          th.style.textAlign = /^:.*:$/.test(rules[index]) ? 'center' : /:$/.test(rules[index]) ? 'right' : 'left';
          inline(th, value); row.appendChild(th);
        });
        head.appendChild(row); table.appendChild(head); i += 2;
        var body = element('tbody');
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          var values = cells(lines[i++]), tr = element('tr');
          headers.forEach(function (_, index) {
            var td = element('td');
            td.style.textAlign = /^:.*:$/.test(rules[index]) ? 'center' : /:$/.test(rules[index]) ? 'right' : 'left';
            inline(td, values[index] || ''); tr.appendChild(td);
          });
          body.appendChild(tr);
        }
        table.appendChild(body); wrap.appendChild(table); fragment.appendChild(wrap); continue;
      }
      var heading = lines[i].match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
      if (heading) { var h = element('h3'); inline(h, heading[1]); fragment.appendChild(h); i++; continue; }
      var item = lines[i].match(/^\s*([-+*]|\d+[.)])\s+(.*)$/);
      if (item) {
        var ordered = /^\d/.test(item[1]), list = element(ordered ? 'ol' : 'ul');
        if (ordered) list.start = parseInt(item[1], 10);
        while (i < lines.length) {
          var next = lines[i].match(/^\s*([-+*]|\d+[.)])\s+(.*)$/);
          if (!next || /^\d/.test(next[1]) !== ordered) break;
          var li = element('li'); inline(li, next[2]); list.appendChild(li); i++;
        }
        fragment.appendChild(list); continue;
      }
      var paragraph = element('p');
      inline(paragraph, lines[i++]);
      while (i < lines.length && !blockStart(lines, i)) {
        paragraph.appendChild(element('br')); inline(paragraph, lines[i++]);
      }
      fragment.appendChild(paragraph);
    }
    container.replaceChildren(fragment);
  };
})();
