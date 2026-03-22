const fs = require('fs');
const path = require('path');
const { Web3 } = require('web3');

async function main() {
  const addresses = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'addresses.json'), 'utf8')
  );

  const web3 = new Web3(addresses.rpcUrl);

  const accounts = await web3.eth.getAccounts();
  const deployer = accounts[0];
  const userSource = accounts[1];
  const userRecipient = accounts[2];

  const tokenAddress = addresses.tokenAddress;
  const htlcAddress = addresses.htlcAddress;

  const tokenAbi = JSON.parse(
    fs.readFileSync('./build/contracts_5_erc20access_sol_AMyToken.abi', 'utf8')
  );

  const token = new web3.eth.Contract(tokenAbi, tokenAddress);

  await token.methods.setupMinter(htlcAddress, true).send({
    from: deployer,
    gas: 200000
  });
  console.log('DualHTLC set as minter');

  await token.methods.setupMinter(deployer, true).send({
    from: deployer,
    gas: 200000
  });
  console.log('Deployer set as minter');

  await token.methods.mint(userSource, 10000).send({
    from: deployer,
    gas: 200000
  });
  console.log('Minted 1000 tokens to source user:', userSource);

  await token.methods.approve(htlcAddress, 10000).send({
    from: userSource,
    gas: 200000
  });
  console.log('Approved 1000 tokens from source user to HTLC');

  const bal1 = await token.methods.balanceOf(userSource).call();
  const allowance = await token.methods.allowance(userSource, htlcAddress).call();

  console.log('source user balance =', bal1.toString());
  console.log('allowance =', allowance.toString());
  console.log('recipient account =', userRecipient);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});