#!/usr/bin/env bash
# This lab supplies a functional Mock/Real protocol peer; the former real-only
# rule-19 waiver is deliberately gone. Every conformance result is enforced.
set -u
cd "$(dirname "$0")/.."
exec node server/test/demo-kit-conformance.mjs . --new --tier=Tester
