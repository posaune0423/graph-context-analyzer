# List the recipes
default:
    @just --list

# Lint, format check, type check and tests (what CI runs)
check:
    bun run check

# Run the tests
test:
    bun test

# Format every file
fmt:
    bun run format

# Put gta and graph-context-analyzer on PATH (~/.bun/bin)
link:
    bun link
