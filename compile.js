const fs = require('fs');
const path = require('path');
const solc = require('solc');

const sources = {
  'contracts/5.erc20access.sol': {
    content: fs.readFileSync('contracts/5.erc20access.sol', 'utf8'),
  },
  'contracts/1_Storage.sol': {
    content: fs.readFileSync('contracts/1_Storage.sol', 'utf8'),
  },
};

function findImports(importPath) {
  // 先尝试当前项目路径
  let fullPath = path.resolve(importPath);
  if (fs.existsSync(fullPath)) {
    return { contents: fs.readFileSync(fullPath, 'utf8') };
  }

  // 再尝试 node_modules
  fullPath = path.resolve('node_modules', importPath);
  if (fs.existsSync(fullPath)) {
    return { contents: fs.readFileSync(fullPath, 'utf8') };
  }

  return { error: `File not found: ${importPath}` };
}

const input = {
  language: 'Solidity',
  sources,
  settings: {
    evmVersion: 'shanghai', // 这里可改成 'paris'
    optimizer: {
      enabled: false,
      runs: 200,
    },
    outputSelection: {
      '*': {
        '*': ['abi', 'evm.bytecode.object'],
      },
    },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));

if (output.errors) {
  let hasError = false;
  for (const err of output.errors) {
    console.log(err.formattedMessage || err.message);
    if (err.severity === 'error') {
      hasError = true;
    }
  }
  if (hasError) {
    process.exit(1);
  }
}

if (!fs.existsSync('build')) {
  fs.mkdirSync('build');
}

for (const fileName of Object.keys(output.contracts)) {
  for (const contractName of Object.keys(output.contracts[fileName])) {
    const contract = output.contracts[fileName][contractName];
    const safeFileName = fileName.replace(/[\/\\.:]/g, '_');

    const abiPath = path.join('build', `${safeFileName}_${contractName}.abi`);
    const binPath = path.join('build', `${safeFileName}_${contractName}.bin`);

    fs.writeFileSync(abiPath, JSON.stringify(contract.abi, null, 2));
    fs.writeFileSync(binPath, contract.evm.bytecode.object || '');

    console.log(`Wrote: ${abiPath}`);
    console.log(`Wrote: ${binPath}`);
  }
}