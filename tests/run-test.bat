@echo off
echo Running tests...
npx tsx --test tests/core.test.ts 2>&1
echo Exit code: %ERRORLEVEL%
