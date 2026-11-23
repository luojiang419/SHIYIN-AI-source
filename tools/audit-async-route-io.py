"""列出async HTTP处理函数中的直接同步I/O；可结合访问日志按实测频率排序。"""
from __future__ import annotations

import argparse
import ast
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
IO_NAMES = {'open', 'load_canvas', 'load_canvas_any', 'save_canvas', 'load_history', 'read_app_config',
            'read_text', 'read_bytes', 'write_text', 'write_bytes', 'glob', 'rglob', 'listdir', 'scandir',
            'mkdir', 'makedirs', 'rename', 'unlink', 'remove', 'stat'}


def dotted(node):
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return dotted(node.value) + '.' + node.attr
    return ''


def audit(source: str, access_log: str = ''):
    records = []
    for function in ast.parse(source).body:
        if not isinstance(function, ast.AsyncFunctionDef):
            continue
        routes = [decorator.args[0].value for decorator in function.decorator_list
                  if isinstance(decorator, ast.Call) and isinstance(decorator.func, ast.Attribute)
                  and decorator.args and isinstance(decorator.args[0], ast.Constant)
                  and isinstance(decorator.args[0].value, str)]
        if not routes:
            continue
        calls = set()
        class DirectCalls(ast.NodeVisitor):
            def visit_FunctionDef(self, _node):
                pass
            visit_AsyncFunctionDef = visit_FunctionDef
            visit_Lambda = visit_FunctionDef
            def visit_Call(self, node):
                name = dotted(node.func)
                if name.split('.')[-1] in IO_NAMES or name.startswith(('DATABASE.', 'ADMIN_DATABASE.', 'sqlite3.')):
                    calls.add(name)
                self.generic_visit(node)
        visitor = DirectCalls()
        for statement in function.body:
            visitor.visit(statement)
        if calls:
            hits = 0
            for route in routes:
                pattern = re.escape(route)
                pattern = re.sub(r'\\\{[^}]+\\\}', '[^ /?]+', pattern)
                hits += len(re.findall(r'"(?:GET|POST|PUT|PATCH|DELETE) ' + pattern + r'(?:[? /])', access_log))
            records.append({'function': function.name, 'line': function.lineno, 'routes': routes,
                            'direct_io': sorted(calls), 'requests': hits})
    return sorted(records, key=lambda item: (-item['requests'], item['line']))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, default=ROOT / 'main.py')
    parser.add_argument('--access-log', type=Path)
    arguments = parser.parse_args()
    log = arguments.access_log.read_text(encoding='utf-8-sig', errors='replace') if arguments.access_log else ''
    print(json.dumps(audit(arguments.source.read_text(encoding='utf-8-sig'), log), ensure_ascii=False, indent=2))
