#!/usr/bin/env python3
"""Bound rebuildable Docker storage while retaining current and rollback images."""
from __future__ import annotations
import argparse
import json
import re
import subprocess

SHA = re.compile(r'^[a-f0-9]{40}$')
REPOSITORIES = {'digishelf-api', 'digishelf-web'}

def obsolete_images(images: list[dict], protected_releases: set[str], used: set[str]) -> list[str]:
    if not protected_releases or any(not SHA.fullmatch(s) for s in protected_releases):
        raise ValueError('Valid protected release commits are required')
    refs=set()
    for item in images:
        repository, tag = item.get('Repository'), item.get('Tag')
        if repository not in REPOSITORIES or not SHA.fullmatch(tag or ''): continue
        ref=f'{repository}:{tag}'
        if tag not in protected_releases and ref not in used: refs.add(ref)
    return sorted(refs)

def run(args: list[str], timeout: int = 60) -> str:
    return subprocess.run(args, check=True, text=True, capture_output=True, timeout=timeout).stdout

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('current');parser.add_argument('previous',nargs='?')
    args=parser.parse_args()
    protected={value for value in (args.current,args.previous) if value}
    # Capture all container references, including stopped containers Docker may need.
    used=set(run(['docker','ps','-a','--format','{{.Image}}']).splitlines())
    images=[json.loads(line) for line in run(['docker','image','ls','--format','{{json .}}']).splitlines()]
    removed=0
    for ref in obsolete_images(images,protected,used):
        # No --force: Docker itself also refuses images referenced by containers.
        try: run(['docker','image','rm',ref]);removed+=1
        except (subprocess.CalledProcessError,subprocess.TimeoutExpired): pass
    result=run(['docker','builder','prune','--force','--keep-storage','4GB'],timeout=180)
    print(f'Removed {removed} unused DigiShelf image tags; current and rollback images retained.')
    print(result.splitlines()[-1] if result.strip() else 'Build cache checked.')

if __name__=='__main__':main()
