"""Проверка принятого SHA main перед сборкой или развёртыванием."""
import argparse
import json
import os
import re
import subprocess

REQUIRED = (
    'quality-gate / Backend tests',
    'quality-gate / Frontend tests, lint, and build',
    'quality-gate / Mandatory web E2E subset',
)


def validate_checks(checks):
    for name in REQUIRED:
        matches = [item for item in checks if item['name'] == name]
        latest = max(matches, key=lambda item: item['id'], default=None)
        if not latest or latest['status'] != 'completed' or latest['conclusion'] != 'success':
            raise ValueError('Проверка кандидата не завершена успешно: ' + name)


def verify(sha, require_current_main=False):
    if not re.fullmatch(r'[0-9a-f]{40}', sha):
        raise ValueError('Нужен полный SHA из 40 символов')
    if os.environ.get('GITHUB_REF') != 'refs/heads/main':
        raise ValueError('Workflow выпуска запускается только из main')
    repo = os.environ['GITHUB_REPOSITORY']
    if repo != '777ubu-ai/urtruck-app':
        raise ValueError('Неверный репозиторий')
    subprocess.run(['git', 'fetch', '--no-tags', 'origin', 'main:refs/remotes/origin/main'], check=True)
    subprocess.run(['git', 'merge-base', '--is-ancestor', sha, 'origin/main'], check=True)
    if require_current_main:
        current = subprocess.check_output(['git', 'rev-parse', 'origin/main'], text=True).strip()
        if sha != current:
            raise ValueError('TEST допускает только текущий SHA main')
    subprocess.run(['git', 'diff', '--exit-code', sha, '--'], check=True)
    resolved = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    if resolved != sha:
        raise ValueError('Checkout отличается от выбранного SHA')
    pages = subprocess.check_output([
        'gh', 'api', '--paginate', '--slurp',
        f'repos/{repo}/commits/{sha}/check-runs?per_page=100',
    ], text=True)
    checks = [item for page in json.loads(pages) for item in page['check_runs']]
    validate_checks(checks)
    print(json.dumps({'source_sha': sha, 'branch': 'main', 'required_checks': 'success'}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--sha', required=True)
    parser.add_argument('--require-current-main', action='store_true')
    args = parser.parse_args()
    verify(args.sha, require_current_main=args.require_current_main)
