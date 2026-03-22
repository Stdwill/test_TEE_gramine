const fs = require('fs');
const path = require('path');
const { Web3 } = require('web3');

async function main() {
  const web3 = new Web3('http://127.0.0.1:8545');

  const accounts = await web3.eth.getAccounts();
  const deployer = accounts[0];

  console.log('deployer:', deployer);

  // ========= 部署 AMyToken =========
  const tokenAbi = JSON.parse(
    fs.readFileSync('./build/contracts_5_erc20access_sol_AMyToken.abi', 'utf8')
  );
  const tokenBytecode =
    '0x' + fs.readFileSync('./build/contracts_5_erc20access_sol_AMyToken.bin', 'utf8');

  const TokenContract = new web3.eth.Contract(tokenAbi);

  const token = await TokenContract.deploy({
    data: tokenBytecode,
    arguments: [deployer] // constructor(address initialOwner)
  }).send({
    from: deployer,
    gas: 6000000
  });

  console.log('AMyToken deployed at:', token.options.address);

  // ========= 部署 DualHTLC =========
  const htlcAbi = JSON.parse(
    fs.readFileSync('./build/contracts_1_Storage_sol_DualHTLC.abi', 'utf8')
  );
  const htlcBytecode =
    '0x' + fs.readFileSync('./build/contracts_1_Storage_sol_DualHTLC.bin', 'utf8');

  const HTLCContract = new web3.eth.Contract(htlcAbi);

  const htlc = await HTLCContract.deploy({
    data: htlcBytecode,
    arguments: [token.options.address] // constructor(IERC20HTLC _token)
  }).send({
    from: deployer,
    gas: 7000000
  });

  console.log('DualHTLC deployed at:', htlc.options.address);

  // ========= 写入地址文件 =========
  const addresses = {
    rpcUrl: 'http://127.0.0.1:8545',
    deployer,
    tokenAddress: token.options.address,
    htlcAddress: htlc.options.address,
    updatedAt: new Date().toISOString()
  };

  const outputPath = path.join(__dirname, 'addresses.json');
  fs.writeFileSync(outputPath, JSON.stringify(addresses, null, 2));

  console.log(`Addresses saved to: ${outputPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});