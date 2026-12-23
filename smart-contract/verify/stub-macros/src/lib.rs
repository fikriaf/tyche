//! Stand-ins for the soroban-sdk macros `treasury/src/lib.rs` uses.
use proc_macro::TokenStream;
use quote::{format_ident, quote};
use syn::{parse_macro_input, Data, DeriveInput, Fields, FnArg, Item, ItemTrait, Pat, TraitItem};

#[proc_macro_attribute]
pub fn contract(_: TokenStream, item: TokenStream) -> TokenStream {
    item
}

#[proc_macro_attribute]
pub fn contractimpl(_: TokenStream, item: TokenStream) -> TokenStream {
    item
}

#[proc_macro_attribute]
pub fn contracterror(_: TokenStream, item: TokenStream) -> TokenStream {
    item
}

/// Structs become machine words in field order, enums become storage keys.
#[proc_macro_attribute]
pub fn contracttype(_: TokenStream, item: TokenStream) -> TokenStream {
    let item = parse_macro_input!(item as DeriveInput);
    let name = &item.ident;
    let code = match &item.data {
        Data::Struct(s) => {
            let names: Vec<_> = s.fields.iter().map(|f| f.ident.clone().unwrap()).collect();
            quote! {
                impl ::soroban_sdk::model::Words for #name {
                    fn put(&self, to: &mut ::soroban_sdk::model::Cursor) {
                        #( ::soroban_sdk::model::Words::put(&self.#names, to); )*
                    }
                    fn take(from: &mut ::soroban_sdk::model::Cursor) -> Self {
                        #name { #( #names: ::soroban_sdk::model::Words::take(from), )* }
                    }
                }
            }
        }
        Data::Enum(e) => {
            let arms = e.variants.iter().enumerate().map(|(i, v)| {
                let variant = &v.ident;
                match &v.fields {
                    Fields::Unit => {
                        quote! { #name::#variant => ::soroban_sdk::model::Key::Slot(#i), }
                    }
                    Fields::Unnamed(f) => {
                        let xs: Vec<_> =
                            (0..f.unnamed.len()).map(|i| format_ident!("x{i}")).collect();
                        quote! { #name::#variant( #(#xs),* ) => {
                            let mut to = ::soroban_sdk::model::Cursor::new();
                            #( ::soroban_sdk::model::Words::put(#xs, &mut to); )*
                            ::soroban_sdk::model::Key::Map(to.words)
                        } }
                    }
                    Fields::Named(_) => unimplemented!(),
                }
            });
            quote! {
                impl ::soroban_sdk::model::StorageKey for #name {
                    fn key(&self) -> ::soroban_sdk::model::Key { match self { #(#arms)* } }
                }
            }
        }
        Data::Union(_) => unimplemented!(),
    };
    quote!(#item #code).into()
}

#[proc_macro_attribute]
pub fn contractevent(_: TokenStream, item: TokenStream) -> TokenStream {
    let Item::Struct(mut item) = parse_macro_input!(item as Item) else { unimplemented!() };
    for field in &mut item.fields {
        field.attrs.retain(|a| !a.path().is_ident("topic"));
    }
    let name = &item.ident;
    quote! {
        #item
        impl #name {
            pub fn publish(&self, _env: &::soroban_sdk::Env) { ::soroban_sdk::model::host().events += 1; }
        }
    }
    .into()
}

/// The only client in the contract is the messenger's, so its call is recorded.
#[proc_macro_attribute]
pub fn contractclient(_: TokenStream, item: TokenStream) -> TokenStream {
    let item = parse_macro_input!(item as ItemTrait);
    let TraitItem::Fn(f) = &item.items[0] else { unimplemented!() };
    let method = &f.sig.ident;
    let args: Vec<_> = f
        .sig
        .inputs
        .iter()
        .skip(1)
        .filter_map(|a| match a {
            FnArg::Typed(t) => match &*t.pat {
                Pat::Ident(p) => {
                    let (n, ty) = (&p.ident, &t.ty);
                    Some(quote!(#n: &#ty))
                }
                _ => None,
            },
            _ => None,
        })
        .collect();
    quote! {
        #item
        pub struct MessengerClient(::soroban_sdk::Address);
        impl MessengerClient {
            pub fn new(_env: &::soroban_sdk::Env, at: &::soroban_sdk::Address) -> Self { Self(at.clone()) }
            #[allow(clippy::too_many_arguments, unused_variables)]
            pub fn #method(&self, #(#args),*) {
                ::soroban_sdk::model::burn(&self.0, caller, *amount, *destination_domain, mint_recipient, burn_token, *max_fee);
            }
        }
    }
    .into()
}
